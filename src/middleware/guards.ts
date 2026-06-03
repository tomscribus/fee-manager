import type { Context, Next } from 'hono';
import type { HonoEnv } from './auth';

// Router-level authorization guard: every route mounted under it requires an
// admin identity. Authentication (who) is done by authMiddleware; this is the
// "what are you allowed to do" layer.
export async function requireAdmin(c: Context<HonoEnv>, next: Next) {
  if (c.get('identity').role !== 'admin') return c.json({ error: 'Accès refusé' }, 403);
  await next();
}
