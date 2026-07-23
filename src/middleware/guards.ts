import type { Context, Next } from 'hono';
import { can, isBackOffice, type HonoEnv } from './auth';

// Réponse 403 partagée (un seul libellé d'« accès refusé »).
export const FORBIDDEN = { error: 'Accès refusé' } as const;

// Gardes d'AUTORISATION par PERMISSION (plus de notion de rôle). L'authentification (qui)
// est faite par authMiddleware ; ici on exige une permission `fees.*` précise sur l'action.
export function requirePermission(perm: string) {
  return async (c: Context<HonoEnv>, next: Next) => {
    if (!can(c.get('identity'), perm)) return c.json(FORBIDDEN, 403);
    await next();
  };
}

// Routes de l'espace perso du PAYÉ (relevé courant, accepter/refuser, dépôt facture, facturation).
// Réservées à un utilisateur SANS permission back-office (un back-office passe par l'admin).
export async function requireCommercial(c: Context<HonoEnv>, next: Next) {
  if (isBackOffice(c.get('identity'))) return c.json(FORBIDDEN, 403);
  await next();
}
