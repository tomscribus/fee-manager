import { Hono } from 'hono';
import type { CrmClient } from '../infrastructure/crm-client';
export function commerciauxRouter(crm: CrmClient) {
  const router = new Hono();

  router.get('/', async (c) => {
    if (!crm.baseUrl) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);
    try {
      return c.json(await crm.get('/ref/crmusers'), 200);
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg.includes('HTTP') ? `CRM → ${msg.split('→ ')[1]}` : `CRM inaccessible : ${msg}` }, 502);
    }
  });

  return router;
}
