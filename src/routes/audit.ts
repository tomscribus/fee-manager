import { Hono } from 'hono';
import type { HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import { PERM } from '../middleware/auth';
import type { AuditRepository } from '../infrastructure/db/audit-repository';

export function auditRouter(auditRepo: AuditRepository) {
  const router = new Hono<HonoEnv>();
  router.use(requirePermission(PERM.AUDIT));

  router.get('/', async (c) => {
    return c.json(await auditRepo.findRecent(200), 200);
  });

  return router;
}
