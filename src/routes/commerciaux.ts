import { Hono } from 'hono';
import { canManage, PERM, type HonoEnv } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import type { CrmClient } from '../infrastructure/crm-client';
export function commerciauxRouter(crm: CrmClient) {
  const router = new Hono<HonoEnv>();
  router.use(requirePermission(PERM.STATEMENTS));   // annuaire = gestion des relevés

  router.get('/', async (c) => {
    if (!crm.baseUrl) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);
    try {
      const [res, managers] = await Promise.all([
        crm.get<{ data?: Array<{ id: number; id_affiliate?: number }> }>('/ref/crmusers'),
        crm.get<{ data?: Array<{ managed_crmusers?: number[]; managed?: string }> }>('/ref/managers'),
      ]);
      const identity = c.get('identity');
      // Seuls les crmusers ATTRIBUÉS à un manager (présents dans iso_crmusers_managers) sont
      // « gérables » → ils seuls apparaissent, MÊME pour un scope global (admin). Un crmuser
      // sans manager n'a personne pour valider son relevé : on ne le propose pas à la génération.
      const attributed = new Set<number>();
      for (const m of managers.data ?? []) {
        const ids = Array.isArray(m.managed_crmusers)
          ? m.managed_crmusers.map(Number)
          : String(m.managed ?? '').split(',').map(s => Number(s.trim())).filter(n => n > 0);
        ids.forEach(id => attributed.add(id));
      }
      // Périmètre SERVEUR : un manager ne reçoit QUE ses crmusers gérés ; en plus, on ne garde
      // que les crmusers attribués à UN manager (l'annuaire non-attribué n'est jamais généré).
      const data = (res.data ?? []).filter(u => canManage(identity, { commercialId: u.id }) && attributed.has(u.id));
      return c.json({ ...res, data }, 200);
    } catch (err) {
      const msg = (err as Error).message;
      return c.json({ error: msg.includes('HTTP') ? `CRM → ${msg.split('→ ')[1]}` : `CRM inaccessible : ${msg}` }, 502);
    }
  });

  return router;
}
