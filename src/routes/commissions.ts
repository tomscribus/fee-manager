import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { StatementService } from '../application/statement-service';
import { canManage, type HonoEnv } from '../middleware/auth';
import { requireAdmin } from '../middleware/guards';

// Le grand livre des commissions — ADMIN UNIQUEMENT. Jamais exposé au commercial
// (il ne voit que ses relevés validés/acceptés). Persisté par défaut ; le live
// (pending) ne se calcule qu'au drill-down sur une personne.
export function commissionsRouter(service: StatementService) {
  const router = new Hono<HonoEnv>();
  router.use(requireAdmin);

  // Persisté : toutes les lignes de commission + leur état, filtrables par
  // user et plage de dates (sur la date du devis).
  router.get('/', async (c) => {
    const commercialId = c.req.query('commercial_id');
    const from = c.req.query('from');
    const to   = c.req.query('to');
    const rows = await service.ledger({
      commercialId: commercialId ? Number(commercialId) : undefined,
      from: from || undefined,
      to:   to   || undefined,
    });
    // Périmètre manager : ne garde que les lignes des crmusers qu'il gère (ou sa population legacy).
    const identity = c.get('identity');
    const scoped = rows.filter(r => canManage(identity, r));
    return c.json(scoped, 200);
  });

  // Live (pending) d'une personne par crmuser_id ARBITRAIRE : on ne peut pas vérifier
  // le périmètre de la cible sans appel CRM → réservé au périmètre GLOBAL (DAF/super-
  // admin). Un manager scopé verrait sinon les commissions hors de sa population.
  router.get(
    '/live',
    zValidator('query', z.object({ crmuser_id: z.coerce.number() })),
    async (c) => {
      const identity = c.get('identity');
      const { crmuser_id } = c.req.valid('query');
      // Global (DAF) OU manager pour SES crmusers gérés. Legacy affilié/interne : on ne peut
      // pas vérifier la population de la cible sans appel CRM → refusé (comme avant).
      const allowed = identity.scope === 'all'
        || (identity.scope === 'managed' && (identity.managedCrmusers ?? []).includes(crmuser_id));
      if (!allowed) return c.json({ error: 'Aperçu live hors périmètre' }, 403);
      return c.json(await service.pendingCommissions(crmuser_id), 200);
    },
  );

  return router;
}
