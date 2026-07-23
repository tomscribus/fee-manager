import { Hono } from 'hono';
import { PERM, type HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import type { CrmClient } from '../infrastructure/crm-client';

// Annuaire des MANAGERS + leur périmètre (crmusers gérés) — admin uniquement.
// Sert à la bannière d'impersonation : un admin superviseur « devient » un manager
// donné pour voir sa vue scopée (le token d'impersonation porte scope='managed' +
// managed_crmusers, décodé par claimsToIdentity → canManage).
export function managersRouter(crm: CrmClient) {
  const router = new Hono<HonoEnv>();
  router.use(requirePermission(PERM.IMPERSONATE));

  router.get('/', async (c) => {
    if (!crm.baseUrl) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);
    try {
      return c.json(await crm.get('/ref/managers'), 200);
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg.includes('HTTP') ? `CRM → ${msg.split('→ ')[1]}` : `CRM inaccessible : ${msg}` }, 502);
    }
  });

  return router;
}
