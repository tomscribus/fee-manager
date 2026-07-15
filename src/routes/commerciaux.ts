import { Hono } from 'hono';
import { canManage, type HonoEnv } from '../middleware/auth';
import { requireAdmin } from '../middleware/guards';
import type { CrmClient } from '../infrastructure/crm-client';
export function commerciauxRouter(crm: CrmClient) {
  const router = new Hono<HonoEnv>();
  router.use(requireAdmin);   // annuaire CRM = admin uniquement (pas les commerciaux)

  router.get('/', async (c) => {
    if (!crm.baseUrl) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);
    try {
      const res = await crm.get<{ data?: Array<{ id: number; id_affiliate?: number }> }>('/ref/crmusers');
      const identity = c.get('identity');
      // Périmètre SERVEUR : un manager ne reçoit QUE les crmusers de son périmètre (jamais tout
      // l'annuaire). Les objets gardent tous leurs champs au runtime (le filtre ne change que la liste).
      const data = (res.data ?? []).filter(u => canManage(identity, { commercialId: u.id, idAffiliate: u.id_affiliate ?? 0 }));
      return c.json({ ...res, data }, 200);
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg.includes('HTTP') ? `CRM → ${msg.split('→ ')[1]}` : `CRM inaccessible : ${msg}` }, 502);
    }
  });

  return router;
}
