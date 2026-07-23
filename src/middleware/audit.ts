import type { Context, Next } from 'hono';
import type { HonoEnv } from './auth';
import type { AuditRepository } from '../infrastructure/db/audit-repository';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// /api/rules/12 → { entityType: 'rules', entityId: 12 } ; /api/rules → { rules, null }
function parseEntity(path: string): { entityType: string | null; entityId: number | null } {
  const m = path.match(/^\/api\/([^/?]+)(?:\/(\d+))?/);
  return { entityType: m?.[1] ?? null, entityId: m?.[2] ? Number(m[2]) : null };
}

// Champs sensibles (RGPD/financier) jamais persistés en clair dans l'audit.
const REDACT_KEYS = new Set(['iban', 'rib', 'bic']);
function redact(v: unknown): unknown {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) {
      out[k] = REDACT_KEYS.has(k.toLowerCase()) && val ? '«redacted»' : val;
    }
    return out;
  }
  return v;
}

// Records every successful mutating request to the audit trail. Runs after the
// handler; the write is fire-and-forget (waitUntil) so it never adds latency.
export function auditMiddleware(auditRepo: AuditRepository) {
  return async (c: Context<HonoEnv>, next: Next) => {
    await next();

    if (!MUTATING.has(c.req.method) || c.res.status >= 400) return;
    const identity = c.get('identity');
    if (!identity) return;

    let payload: unknown;
    if ((c.req.header('content-type') ?? '').includes('application/json')) {
      try { payload = redact(await c.req.json()); } catch { /* unparseable / already-consumed body */ }
    }

    const { entityType, entityId } = parseEntity(c.req.path);
    const write = auditRepo.insert({
      actorId:   identity.id,
      actorName: identity.name,
      actorRole: identity.perms.join(',') || 'commercial',   // permissions Fees de l'acteur (ou payé)
      method:    c.req.method,
      path:      c.req.path,
      entityType,
      entityId,
      status:    c.res.status,
      payload,
    }).catch(err => console.error('audit insert failed', err));

    // Workers: flush after responding. Local (no executionCtx): await inline.
    try { c.executionCtx.waitUntil(write); } catch { await write; }
  };
}
