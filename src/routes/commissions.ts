import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import type { StatementService } from '../application/statement-service';
import type { HonoEnv } from '../middleware/auth';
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
    // Périmètre manager : 'affiliate' → affiliés (id_affiliate>0), 'internal' → internes.
    const { scope } = c.get('identity');
    const scoped = scope === 'all' ? rows
      : rows.filter(r => scope === 'affiliate' ? r.idAffiliate > 0 : r.idAffiliate === 0);
    return c.json(scoped, 200);
  });

  // Live (pending) d'une personne : devis pas encore sur un relevé.
  router.get(
    '/live',
    zValidator('query', z.object({ crmuser_id: z.coerce.number() })),
    async (c) => {
      const { crmuser_id } = c.req.valid('query');
      return c.json(await service.pendingCommissions(crmuser_id), 200);
    },
  );

  return router;
}
