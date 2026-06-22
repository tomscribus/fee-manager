import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';

export type Identity = {
  id:     number;
  name:   string;
  role:   string;
  claims: Record<string, unknown>;
};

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
};

export type HonoEnv = {
  Bindings: Bindings;
  Variables: { identity: Identity };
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
  return {
    id,
    name:   String(claims['name'] ?? claims['user_name'] ?? `User ${id}`),
    role:   String(claims['role'] ?? 'commercial'),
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

// JWKS de l'IdP EMBARQUÉ : un Worker Cloudflare ne peut pas fetch
// id.groupeverlaine.com (Worker → app edge même réseau Cloudflare → non-200), donc
// pas de createRemoteJWKSet. Clé EC P-256 / ES256.
// ⚠️ À METTRE À JOUR si l'IdP fait tourner sa clé (le `kid` change).
const IDP_JWKS: JSONWebKeySet = {
  keys: [{
    kty: 'EC', crv: 'P-256',
    x:   'LwnkhfQFCVIWELS4M82bnXYRHS4-WrC5SabyKU6tesE',
    y:   'XML3_BBTykxhD_9Q4oWJleFP20sVHxJI5wNPn3QNeCs',
    kid: '9f0a41a5-7386-4075-99a1-4b2859b60de9', use: 'sig', alg: 'ES256',
  }],
};
let   idpJwks: ReturnType<typeof createLocalJWKSet> | null = null;
const getIdpJwks = () => (idpJwks ??= createLocalJWKSet(IDP_JWKS));

function bearerFrom(authHeader: string | undefined): string | null {
  if (!authHeader?.startsWith('Bearer ')) return null;
  const t = authHeader.slice(7).trim();
  return t || null;
}

// Vérif LOCALE du token (rejette forgé/expiré sans appeler le CRM).
async function verifyAccessToken(token: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, getIdpJwks(), { issuer: IDP_ISSUER, audience: IDP_AUDIENCE });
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
  // 1) Vérif locale (defense in depth).
  const claims = await verifyAccessToken(token);
  if (!claims) return null;

  const props   = (claims['properties'] && typeof claims['properties'] === 'object')
    ? claims['properties'] as Record<string, unknown> : {};
  const roles   = Array.isArray(props['roles']) ? (props['roles'] as unknown[]).map(String) : [];
  const email   = String(props['email'] ?? '');
  const isAdmin = roles.some(r => r === 'admin' || r === 'DAF');

  // 2) Résolution crmuser via le CRM (source de vérité, auto-scopée au porteur).
  const crm = await resolveCrmIdentity(token, env.CRM_BASE_URL);
  if (crm && crm.id_crmuser) {
    return {
      id:     crm.id_crmuser,
      name:   crm.user_name || email || `User ${crm.id_crmuser}`,
      role:   isAdmin ? 'admin' : 'commercial',   // interne/affilié résolu par le feed CRM (crmuser_id)
      claims: { ...claims, crmuser_id: crm.id_crmuser, id_affiliate: crm.id_affiliate, roles },
    };
  }

  // Admin sans compte CRM (rare) : accepté via le rôle vérifié localement.
  if (isAdmin) return { id: 0, name: email || 'Admin', role: 'admin', claims };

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
