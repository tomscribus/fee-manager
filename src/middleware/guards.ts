import type { Context, Next } from 'hono';
import type { HonoEnv } from './auth';

// Réponse 403 partagée (un seul libellé d'« accès refusé »).
export const FORBIDDEN = { error: 'Accès refusé' } as const;

// Gardes d'autorisation, en forme MIDDLEWARE (montables au niveau router via
// `router.use(...)` OU par-route via `router.get(path, requireAdmin, handler)`).
// L'authentification (qui) est faite par authMiddleware ; ici on décide du droit.
export async function requireAdmin(c: Context<HonoEnv>, next: Next) {
  if (c.get('identity').role !== 'admin') return c.json(FORBIDDEN, 403);
  await next();
}

// Routes réservées au commercial/affilié (espace perso) : un admin n'y a pas accès.
export async function requireCommercial(c: Context<HonoEnv>, next: Next) {
  if (c.get('identity').role === 'admin') return c.json(FORBIDDEN, 403);
  await next();
}
