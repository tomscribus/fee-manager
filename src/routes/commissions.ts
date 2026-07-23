import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { StatementService } from '../application/statement-service';
import { canManage, PERM, type HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';

// Le grand livre des commissions — ADMIN UNIQUEMENT. Jamais exposé au commercial
// (il ne voit que ses relevés validés/acceptés). Persisté par défaut ; le live
// (pending) ne se calcule qu'au drill-down sur une personne.
export function commissionsRouter(service: StatementService) {
  const router = new Hono<HonoEnv>();
  router.use(requirePermission(PERM.STATEMENTS));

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
      // Ownership : global (perm all) OU manager pour SES crmusers gérés (défensif si vide).
      if (!canManage(identity, { commercialId: crmuser_id })) return c.json({ error: 'Aperçu live hors périmètre' }, 403);
      return c.json(await service.pendingCommissions(crmuser_id), 200);
    },
  );

  return router;
}
