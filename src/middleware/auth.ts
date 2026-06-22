import { createRemoteJWKSet, jwtVerify } from 'jose';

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

// ── SSO id.groupeverlaine.com : cookie `id_at` vérifié via JWKS (ES256) ────────
// L'IdP émet un access token JWT (aud=identity) dans un cookie HttpOnly posé sur
// `.groupeverlaine.com`. On le vérifie en stateless (signature JWKS + iss/aud/exp).

const IDP_ISSUER   = 'https://id.groupeverlaine.com';
const IDP_AUDIENCE = 'identity';
let   idpJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
const getIdpJwks = () =>
  (idpJwks ??= createRemoteJWKSet(new URL(`${IDP_ISSUER}/.well-known/jwks.json`)));

function getCookie(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

async function verifyIdAt(token: string): Promise<Record<string, unknown> | null> {
  try {
    const { payload } = await jwtVerify(token, getIdpJwks(), { issuer: IDP_ISSUER, audience: IDP_AUDIENCE });
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Bénéficiaires : on résout crmuser_id + id_affiliate en transmettant l'`id_at`
// au `/me` du CRM (qui fait déjà le mapping email→iso_crmusers). Le CRM est la
// source de vérité ; pas de copie d'annuaire côté fee-manager.
type CrmMeUser = { id_crmuser: number; user_name: string; id_affiliate: number };
async function resolveCrmUser(idAt: string, crmBaseUrl: string): Promise<CrmMeUser | null> {
  try {
    const res = await fetch(`${crmBaseUrl}/me`, { headers: { Cookie: `id_at=${idAt}` } });
    if (!res.ok) return null;
    const body = await res.json() as { user?: CrmMeUser };
    return body.user ?? null;
  } catch {
    return null;
  }
}

export async function identityFromIdAt(idAt: string, env: Bindings): Promise<Identity | null> {
  const claims = await verifyIdAt(idAt);
  if (!claims) return null;
  const roles = Array.isArray(claims['roles']) ? (claims['roles'] as unknown[]).map(String) : [];
  const email = String(claims['email'] ?? '');

  // Admin = rôle IdP (admin / DAF scopé fees) — pas besoin d'un compte CRM.
  if (roles.some(r => r === 'admin' || r === 'DAF')) {
    return { id: 0, name: email || 'Admin', role: 'admin', claims };
  }

  // Sinon = bénéficiaire : crmuser_id (pivot du feed) + id_affiliate via le CRM.
  const u = await resolveCrmUser(idAt, env.CRM_BASE_URL);
  if (!u || !u.id_crmuser) return null;
  return {
    id:     u.id_crmuser,
    name:   u.user_name || email || `User ${u.id_crmuser}`,
    role:   'commercial',   // interne/affilié est résolu par le CRM via crmuser_id (feed unifié)
    claims: { ...claims, crmuser_id: u.id_crmuser, id_affiliate: u.id_affiliate },
  };
}

export async function authMiddleware(
  c: { req: { header: (k: string) => string | undefined }; env: Bindings; set: (k: string, v: unknown) => void; json: (b: unknown, s: number) => Response },
  next: () => Promise<void>,
): Promise<Response | void> {
  // 1) SSO (si activé) : cookie `id_at` vérifié (JWKS). Présent ⇒ on s'y tient
  //    (pas de fallback silencieux vers un token non vérifié si la session est
  //    invalide). Le flag IDP_AUTH est un kill-switch : off ⇒ comportement actuel.
  if (c.env?.IDP_AUTH === 'true') {
    const idAt = getCookie(c.req.header('Cookie'), 'id_at');
    if (idAt) {
      const identity = await identityFromIdAt(idAt, c.env);
      if (!identity) return c.json({ error: 'Session invalide' }, 401) as Response;
      c.set('identity', identity);
      return await next();
    }
  }

  // 2) Transition/dev : identité de dev OU Bearer NON vérifié (à retirer une fois
  //    le SSO `id_at` en place partout).
  const devRaw = c.env?.TEST_JWT ?? c.env?.COMMERCIAL_DEV_IDENTITY;
  const identity = resolveIdentity(c.req.header('Authorization'), devRaw);
  if (!identity) return c.json({ error: 'Non authentifié' }, 401) as Response;
  c.set('identity', identity);
  await next();
}
