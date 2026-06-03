import { Hono } from 'hono';
import type { HonoEnv } from '../middleware/auth';
import type { AuditRepository } from '../infrastructure/db/audit-repository';

export function auditRouter(auditRepo: AuditRepository) {
  const router = new Hono<HonoEnv>();

  router.get('/', async (c) => {
    if (c.get('identity').role !== 'admin') return c.json({ error: 'Accès refusé' }, 403);
    return c.json(await auditRepo.findRecent(200), 200);
  });

  return router;
}
