import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';

// Périmètre de gestion d'un admin : 'all' (DAF/admin), 'affiliate' (manager
// affilié → ne voit que les relevés affiliés), 'internal' (manager interne).
export type Scope = 'all' | 'affiliate' | 'internal';

export type Identity = {
  id:     number;
  name:   string;
  role:   string;
  canPay: boolean;   // rôle DAF : seul habilité à déclencher les paiements (SoD)
  scope:  Scope;     // périmètre de gestion (population affilié/interne)
  claims: Record<string, unknown>;
};

// Rôles IdP donnant accès admin à fee-manager (+ leur périmètre).
const ADMIN_ROLES = ['admin', 'DAF', 'manager-affilie', 'manager-interne'];
function scopeFromRoles(roles: string[]): Scope {
  if (roles.includes('admin') || roles.includes('DAF')) return 'all';
  if (roles.includes('manager-affilie')) return 'affiliate';
  if (roles.includes('manager-interne')) return 'internal';
  return 'all';
}

export type Bindings = {
  DB:                        D1Database;
  BUCKET:                    R2Bucket;
  AI:                        Ai;
  TEST_JWT?:                 string;
  COMMERCIAL_DEV_IDENTITY?:  string;
  CRM_BASE_URL:              string;
  CRM_API_TOKEN:             string;
  FRONTEND_URL?:             string;
  IDP_AUTH?:                 string;   // 'true' ⇒ active la vérif SSO `id_at` (kill-switch)
  ALLOW_DEV_AUTH?:           string;   // 'true' ⇒ accepte AUSSI les tokens dev (.dev) pour les démos

  COMPANY_NAME?:             string;   // compte débiteur entreprise (fichier SEPA)
  COMPANY_IBAN?:             string;
  COMPANY_BIC?:              string;
};

export type HonoEnv = {
  Bindings: Bindings;
  // `statement` est posé par le middleware loadStatement (routes /:id) → évite de
  // recharger/réautoriser le relevé dans chaque handler.
  Variables: { identity: Identity; statement?: StatementWithItems };
};

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const [, payload] = token.split('.');
    if (!payload) return null;
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(base64)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function claimsToIdentity(claims: Record<string, unknown>): Identity | null {
  const id = Number(claims['crmuser_id'] ?? claims['id'] ?? 0);
  if (!id) return null;
  const roles = Array.isArray(claims['roles']) ? (claims['roles'] as unknown[]).map(String) : [];
  return {
    id,
    name:   String(claims['name'] ?? claims['user_name'] ?? `User ${id}`),
    role:   String(claims['role'] ?? 'commercial'),
    canPay: claims['canPay'] === true || roles.includes('DAF'),
    scope:  (claims['scope'] === 'affiliate' || claims['scope'] === 'internal') ? claims['scope'] : scopeFromRoles(roles),
    claims,
  };
}

export function resolveIdentity(authHeader: string | undefined, devRaw?: string): Identity | null {
  if (devRaw) {
    try { return claimsToIdentity(JSON.parse(devRaw) as Record<string, unknown>); } catch { return null; }
  }
  if (!authHeader?.startsWith('Bearer ')) return null;
  const claims = decodeJwtPayload(authHeader.slice(7));
  return claims ? claimsToIdentity(claims) : null;
}

// ── SSO id.groupeverlaine.com : access token Fees (Bearer) vérifié via JWKS ────
// Modèle app-token : le front obtient un access token (aud=fees.groupeverlaine.com,
// claims sous `properties`) via OAuth code+PKCE et l'envoie en `Authorization:
// Bearer`. On le VÉRIFIE LOCALEMENT (signature JWKS ES256 + iss/aud/exp — defense
// in depth), PUIS on résout crmuser_id/id_affiliate via l'endpoint `/identity` du
// CRM (qui re-vérifie le token et ne renvoie que l'identité du porteur).

const IDP_ISSUER   = 'https://id.groupeverlaine.com';
const IDP_AUDIENCE = 'fees.groupeverlaine.com';

// JWKS de l'IdP via PROXY CRM : un Worker Cloudflare ne peut pas fetch
// id.groupeverlaine.com (la sous-requête court-circuite l'app edge et tape l'origine
// nginx → 404). On récupère donc les clés via `${CRM_BASE_URL}/jwks` (le CRM, lui,
// y arrive), avec cache in-isolate (TTL 1h) → rotation de clé automatique.
// Fallback embarqué si le proxy CRM est indisponible (résilience).
const IDP_JWKS_FALLBACK: JSONWebKeySet = {
  keys: [{
    kty: 'EC', crv: 'P-256',
    x:   'LwnkhfQFCVIWELS4M82bnXYRHS4-WrC5SabyKU6tesE',
    y:   'XML3_BBTykxhD_9Q4oWJleFP20sVHxJI5wNPn3QNeCs',
    kid: '9f0a41a5-7386-4075-99a1-4b2859b60de9', use: 'sig', alg: 'ES256',
  }],
};
const JWKS_TTL_MS = 3600_000;
let   keySetCache: { keySet: ReturnType<typeof createLocalJWKSet>; exp: number } | null = null;

async function getKeySet(crmBaseUrl: string): Promise<ReturnType<typeof createLocalJWKSet>> {
  const now = Date.now();
  if (keySetCache && keySetCache.exp > now) return keySetCache.keySet;
  let jwks: JSONWebKeySet = IDP_JWKS_FALLBACK;
  try {
    const res = await fetch(`${crmBaseUrl}/jwks`);
    if (res.ok) {
      const body = await res.json() as JSONWebKeySet;
      if (Array.isArray(body?.keys) && body.keys.length > 0) jwks = body;
    }
  } catch { /* garde le fallback embarqué */ }
  const keySet = createLocalJWKSet(jwks);
  keySetCache = { keySet, exp: now + JWKS_TTL_MS };
  return keySet;
}

function bearerFrom(authHeader: string | undefined): string | null {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const t = authHeader.slice(7).trim();
  return t || null;
}

// Vérif LOCALE du token (rejette forgé/expiré). Clés via le proxy CRM (cachées).
async function verifyAccessToken(token: string, crmBaseUrl: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, await getKeySet(crmBaseUrl), { issuer: IDP_ISSUER, audience: IDP_AUDIENCE });
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Résolution crmuser_id + id_affiliate via `/identity` du CRM (auto-scopé : renvoie
// l'identité DU PORTEUR du token). Le CRM est la source de vérité (email→iso_crmusers).
type CrmIdentity = { id_crmuser: number; user_name: string; id_affiliate: number; roles?: string[] };
async function resolveCrmIdentity(token: string, crmBaseUrl: string): Promise<CrmIdentity | null> {
  try {
    const res = await fetch(`${crmBaseUrl}/identity`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const body = await res.json() as { data?: CrmIdentity };
    return body.data ?? null;
  } catch {
    return null;
  }
}

export async function identityFromToken(token: string, env: Bindings): Promise<Identity | null> {
  // 1) Vérif locale (defense in depth) — clés via le proxy JWKS du CRM.
  const claims = await verifyAccessToken(token, env.CRM_BASE_URL);
  if (!claims) return null;

  const props   = (claims['properties'] && typeof claims['properties'] === 'object')
    ? claims['properties'] as Record<string, unknown> : {};
  const roles   = Array.isArray(props['roles']) ? (props['roles'] as unknown[]).map(String) : [];
  const email   = String(props['email'] ?? '');
  const isAdmin = roles.some(r => ADMIN_ROLES.includes(r));
  const canPay  = roles.includes('DAF');   // SoD : seul le DAF déclenche les paiements
  const scope   = scopeFromRoles(roles);

  // 2) Résolution crmuser via le CRM (source de vérité, auto-scopée au porteur).
  const crm = await resolveCrmIdentity(token, env.CRM_BASE_URL);
  if (crm && crm.id_crmuser) {
    return {
      id:     crm.id_crmuser,
      name:   crm.user_name || email || `User ${crm.id_crmuser}`,
      role:   isAdmin ? 'admin' : 'commercial',   // interne/affilié résolu par le feed CRM (crmuser_id)
      canPay, scope,
      claims: { ...claims, crmuser_id: crm.id_crmuser, id_affiliate: crm.id_affiliate, roles },
    };
  }

  // Admin sans compte CRM (rare) : accepté via le rôle vérifié localement.
  if (isAdmin) return { id: 0, name: email || 'Admin', role: 'admin', canPay, scope, claims };

  return null;   // token valide mais pas de compte CRM ⇒ pas d'accès
}

export async function authMiddleware(
  c: { req: { header: (k: string) => string | undefined }; env: Bindings; set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response },
  next: () => Promise<void>,
): Promise<Response | void> {
  // 1) SSO (si activé) : access token Fees en Bearer, vérifié (JWKS). Présent ⇒ on
  //    s'y tient (pas de fallback silencieux vers un token non vérifié). Le flag
  //    IDP_AUTH est un kill-switch : off ⇒ comportement dev/Bearer actuel.
  if (c.env?.IDP_AUTH === 'true') {
    const token = bearerFrom(c.req.header('Authorization'));
    if (token) {
      // Démo : token dev (non signé, suffixe « .dev ») accepté UNIQUEMENT si
      // ALLOW_DEV_AUTH. N'altère PAS le SSO : les vrais access tokens restent
      // vérifiés via JWKS ci-dessous (un token .dev ne passerait jamais la vérif).
      if (c.env?.ALLOW_DEV_AUTH === 'true' && token.endsWith('.dev')) {
        const dev = resolveIdentity(`Bearer ${token}`);
        if (dev) { c.set('identity', dev); return await next(); }
      }
      const identity = await identityFromToken(token, c.env);
      if (!identity) return c.json({ error: 'Session invalide' }, 401) as Response;
      c.set('identity', identity);
      return await next();
    }
  }

  // 2) Transition/dev : identité de dev OU Bearer NON vérifié (à retirer une fois
  //    le SSO en place partout).
  const devRaw = c.env?.TEST_JWT ?? c.env?.COMMERCIAL_DEV_IDENTITY;
  const identity = resolveIdentity(c.req.header('Authorization'), devRaw);
  if (!identity) return c.json({ error: 'Non authentifié' }, 401) as Response;
  c.set('identity', identity);
  await next();
}
