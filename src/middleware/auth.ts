import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';

// Périmètre de gestion d'un admin :
//  - 'all'      : DAF / admin → tout
//  - 'managed'  : manager scopé par SES crmusers gérés (iso_crmusers_managers) — le modèle courant
//  - 'affiliate'/'internal' : LEGACY (managers affilié/interne, filtre par population id_affiliate)
export type Scope = 'all' | 'managed' | 'affiliate' | 'internal';

// LEGACY : un relevé (par son id_affiliate : 0 = interne, >0 = affilié) est-il dans le
// périmètre population donné ? Conservé pour les managers affilié/interne existants.
export function inScope(scope: Scope, idAffiliate: number): boolean {
  return scope === 'all' || (scope === 'affiliate' ? idAffiliate > 0 : scope === 'internal' ? idAffiliate === 0 : false);
}

export type Identity = {
  id:     number;
  name:   string;
  role:   string;
  canPay: boolean;   // rôle DAF : seul habilité à déclencher les paiements (SoD)
  scope:  Scope;     // périmètre de gestion
  managedCrmusers?: number[];   // scope 'managed' : les crmusers que ce manager gère (via /identity)
  claims: Record<string, unknown>;
  canImpersonate?: boolean;   // vrai admin + DEV_IMPERSONATION (ou local) → bannière d'impersonation
};

// Un manager peut-il agir sur ce relevé (par son crmuser ASSIGNÉ + sa population) ?
//   admin/DAF → tout ; 'managed' → uniquement ses crmusers gérés ; affilié/interne → LEGACY population.
export function canManage(identity: Identity, s: { commercialId: number; idAffiliate: number }): boolean {
  if (identity.scope === 'all') return true;
  if (identity.scope === 'managed') return (identity.managedCrmusers ?? []).includes(s.commercialId);
  return inScope(identity.scope, s.idAffiliate);
}

// Rôles IdP donnant accès admin à fee-manager (+ leur périmètre).
const ADMIN_ROLES = ['admin', 'DAF', 'manager', 'manager-affilie', 'manager-interne'];
function scopeFromRoles(roles: string[]): Scope {
  if (roles.includes('admin') || roles.includes('DAF')) return 'all';
  if (roles.includes('manager')) return 'managed';   // scopé par iso_crmusers_managers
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
  // Auth FAIL-CLOSED : par défaut (non posé) = SSO vérifié OBLIGATOIRE, aucun
  // fallback non-vérifié. 'dev' = accepte les tokens NON vérifiés (local/test
  // UNIQUEMENT — le worker ne pose jamais ce flag).
  AUTH_MODE?:                string;
  // 'true' ⇒ un VRAI admin (SSO) peut impersonner via le header X-Impersonate (bannière dev
  // en prod). Ne contourne JAMAIS l'auth : sans token admin vérifié, aucun effet.
  DEV_IMPERSONATION?:        string;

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

const SCOPES: Scope[] = ['all', 'managed', 'affiliate', 'internal'];
function claimsToIdentity(claims: Record<string, unknown>): Identity | null {
  const id = Number(claims['crmuser_id'] ?? claims['id'] ?? 0);
  if (!id) return null;
  const roles = Array.isArray(claims['roles']) ? (claims['roles'] as unknown[]).map(String) : [];
  const scope = SCOPES.includes(claims['scope'] as Scope) ? claims['scope'] as Scope : scopeFromRoles(roles);
  return {
    id,
    name:   String(claims['name'] ?? claims['user_name'] ?? `User ${id}`),
    role:   String(claims['role'] ?? 'commercial'),
    canPay: claims['canPay'] === true || roles.includes('DAF'),
    scope,
    managedCrmusers: scope === 'managed'
      ? (Array.isArray(claims['managed_crmusers']) ? (claims['managed_crmusers'] as unknown[]).map(Number) : [])
      : undefined,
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
type CrmIdentity = { id_crmuser: number; user_name: string; id_affiliate: number; roles?: string[]; managed_crmusers?: number[] };

// Cache par-isolate de la résolution `/identity`, keyé par token (comme le cache
// JWKS). Sinon le CRM est appelé à CHAQUE requête → latence + dépendance dure (un
// blip CRM = 401 pour tous les commerciaux). On ne cache QUE les succès : un échec
// n'est pas mémorisé (on retente). TTL court → un compte désactivé est recoupé vite.
const IDENTITY_TTL_MS = 5 * 60_000;
const identityCache = new Map<string, { value: CrmIdentity; exp: number }>();
export function clearIdentityCache(): void { identityCache.clear(); }   // pour les tests

// CRM injoignable (5xx / réseau / timeout) — distinct de « pas d'identité ». Permet
// au middleware de renvoyer 503 (et non 401) : token valide, c'est le CRM qui est down.
export class CrmUnavailableError extends Error {}

// 'ok' : CRM joignable (identity = l'identité, ou null si pas de compte / 4xx).
// 'unavailable' : CRM injoignable → 503.
export type CrmResolve = { status: 'ok'; identity: CrmIdentity | null } | { status: 'unavailable' };

export async function resolveCrmIdentity(token: string, crmBaseUrl: string): Promise<CrmResolve> {
  const now = Date.now();
  const hit = identityCache.get(token);
  if (hit && hit.exp > now) return { status: 'ok', identity: hit.value };
  try {
    const res = await fetch(`${crmBaseUrl}/identity`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status >= 500) return { status: 'unavailable' };   // CRM en erreur → 503
    if (!res.ok)           return { status: 'ok', identity: null };   // 4xx : pas d'accès → 401
    const body = await res.json() as { data?: CrmIdentity };
    const id = body.data ?? null;
    if (id) {
      if (identityCache.size >= 1000) identityCache.clear();   // borne mémoire (par-isolate)
      identityCache.set(token, { value: id, exp: now + IDENTITY_TTL_MS });
    }
    return { status: 'ok', identity: id };
  } catch {
    return { status: 'unavailable' };   // réseau / timeout → CRM down → 503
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

  // CRM injoignable : l'admin (rôle vérifié localement) passe sans le CRM ; le
  // commercial a besoin du crmuser → 503 (token valide, c'est le CRM qui est down).
  if (crm.status === 'unavailable') {
    if (isAdmin) return { id: 0, name: email || 'Admin', role: 'admin', canPay, scope, claims };
    throw new CrmUnavailableError();
  }

  const ci = crm.identity;
  if (ci && ci.id_crmuser) {
    // Scope 'managed' (rôle manager) : liste des crmusers gérés fournie par /identity.
    // Fail-closed : un manager sans liste ne gère PERSONNE (jamais 'tout' par défaut).
    const managedCrmusers = scope === 'managed'
      ? (Array.isArray(ci.managed_crmusers) ? ci.managed_crmusers.map(Number) : [])
      : undefined;
    return {
      id:     ci.id_crmuser,
      name:   ci.user_name || email || `User ${ci.id_crmuser}`,
      role:   isAdmin ? 'admin' : 'commercial',   // interne/affilié résolu par le feed CRM (crmuser_id)
      canPay, scope, managedCrmusers,
      claims: { ...claims, crmuser_id: ci.id_crmuser, id_affiliate: ci.id_affiliate, roles },
    };
  }

  // Admin sans compte CRM (rare) : accepté via le rôle vérifié localement.
  if (isAdmin) return { id: 0, name: email || 'Admin', role: 'admin', canPay, scope, claims };

  return null;   // token valide mais pas de compte CRM ⇒ pas d'accès
}

// Impersonation : un VRAI admin peut prendre l'identité passée dans X-Impersonate (un token
// dev décodé) SI c'est activé — AUTH_MODE=dev (local) ou DEV_IMPERSONATION=true (prod). Gate
// sur base.role==='admin' : un non-admin ne peut JAMAIS impersonner (le header est ignoré). Le
// token de BASE reste vérifié (SSO en prod) → aucun contournement d'auth. `canImpersonate` est
// posé sur l'identité effective pour piloter la bannière côté front.
function withImpersonation(base: Identity, env: Bindings, header: string | undefined): Identity {
  const allowed = (env.AUTH_MODE === 'dev' || env.DEV_IMPERSONATION === 'true') && base.role === 'admin';
  if (!allowed) return { ...base, canImpersonate: false };
  const imp = header ? resolveIdentity(`Bearer ${header}`) : null;
  return imp ? { ...imp, canImpersonate: true } : { ...base, canImpersonate: true };
}

export async function authMiddleware(
  c: { req: { header: (k: string) => string | undefined }; env: Bindings; set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response },
  next: () => Promise<void>,
): Promise<Response | void> {
  const authHeader  = c.req.header('Authorization');
  const impersonate = c.req.header('X-Impersonate');

  // MODE DEV explicite (local/test UNIQUEMENT) : identité depuis le Bearer NON
  // vérifié (ou TEST_JWT). Le worker de prod ne pose JAMAIS AUTH_MODE → jamais ici.
  if (c.env?.AUTH_MODE === 'dev') {
    const devRaw   = c.env?.TEST_JWT ?? c.env?.COMMERCIAL_DEV_IDENTITY;
    const identity = resolveIdentity(authHeader, devRaw);
    if (!identity) return c.json({ error: 'Non authentifié' }, 401) as Response;
    c.set('identity', withImpersonation(identity, c.env, impersonate));
    return await next();
  }

  // DÉFAUT (fail-closed) : SSO vérifié OBLIGATOIRE. Plus AUCUN fallback non-vérifié
  // (les tokens .dev anonymes ne sont PLUS acceptés — trou de sécu supprimé). Oublier/
  // retirer un flag = verrouillé, jamais ouvert. L'impersonation exige un VRAI admin SSO.
  const token = bearerFrom(authHeader);
  if (!token) return c.json({ error: 'Non authentifié' }, 401) as Response;

  try {
    const identity = await identityFromToken(token, c.env);
    if (!identity) return c.json({ error: 'Session invalide' }, 401) as Response;
    c.set('identity', withImpersonation(identity, c.env, impersonate));
    return await next();
  } catch (e) {
    // CRM indispo : 503 (et non 401) → le front ne tente PAS un refresh inutile.
    if (e instanceof CrmUnavailableError)
      return c.json({ error: 'Service temporairement indisponible (CRM)' }, 503) as Response;
    throw e;
  }
}
