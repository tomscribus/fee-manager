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

// Autorise si l'identité a AU MOINS UNE des permissions listées. Ex. la coche « vérifié »
// est posée par le MANAGER (fees.statements.manage) ou le FEE CONTROLLER (fees.control).
export function requireAnyPermission(...perms: string[]) {
  return async (c: Context<HonoEnv>, next: Next) => {
    if (!perms.some(p => can(c.get('identity'), p))) return c.json(FORBIDDEN, 403);
    await next();
  };
}

// Routes de l'espace perso du PAYÉ (relevé courant, accepter/refuser, dépôt facture, facturation).
// Réservées à un utilisateur SANS permission back-office (un back-office passe par l'admin).
export async function requireCommercial(c: Context<HonoEnv>, next: Next) {
  if (isBackOffice(c.get('identity'))) return c.json(FORBIDDEN, 403);
  await next();
}
