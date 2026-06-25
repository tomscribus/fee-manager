import { Hono } from 'hono';
import type { HonoEnv } from '../middleware/auth';
import { requireAdmin } from '../middleware/guards';
import type { AuditRepository } from '../infrastructure/db/audit-repository';

export function auditRouter(auditRepo: AuditRepository) {
  const router = new Hono<HonoEnv>();
  router.use(requireAdmin);   // journal d'audit = admin only (garde partagée)

  router.get('/', async (c) => {
    return c.json(await auditRepo.findRecent(200), 200);
  });

  return router;
}
