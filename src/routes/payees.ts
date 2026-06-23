import { Hono } from 'hono';
import type { CrmClient } from '../infrastructure/crm-client';
import type { PayeeRepository } from '../infrastructure/db/payee-repository';
import type { HonoEnv } from '../middleware/auth';

type CrmUser = {
  id: number; user_name: string; id_profil: number;
  id_affiliate: number; owned_affiliate_id?: number;
};

// Validation IBAN basique (pays + clé + 10..30 alphanum, espaces tolérés).
function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban) ? iban : null;
}

export function payeesRouter(repo: PayeeRepository, crm: CrmClient) {
  const router = new Hono<HonoEnv>();

  // Données sensibles (IBAN, RIB) → réservé à l'administration/finance.
  router.use('*', async (c, next) => {
    if (c.get('identity')?.role !== 'admin') return c.json({ error: "Réservé à l'administration" }, 403);
    return next();
  });

  // Liste des payés (depuis le CRM) jointe aux métadonnées (IBAN masqué + TVA).
  router.get('/', async (c) => {
    if (!crm.baseUrl) return c.json({ error: 'CRM_BASE_URL non configuré' }, 503);
    let users: CrmUser[];
    try {
      const resp = await crm.get<{ data: CrmUser[] }>('/ref/crmusers');
      users = resp.data ?? [];
    } catch (err) {
      return c.json({ error: `CRM inaccessible : ${(err as Error).message}` }, 502);
    }
    const meta = new Map((await repo.findAll()).map(m => [m.crmuserId, m]));
    const data = users.map(u => {
      const m = meta.get(u.id);
      return {
        id:           u.id,
        user_name:    u.user_name,
        id_profil:    u.id_profil,
        id_affiliate: u.id_affiliate,
        type:         u.id_affiliate > 0 ? 'affilié' : 'interne',
        vat_eligible: m ? m.vatEligible : true,
        iban_last4:   m?.iban ? m.iban.slice(-4) : null,
        has_iban:     !!m?.iban,
      };
    });
    return c.json({ data });
  });

  // Upsert des métadonnées d'un payé. `iban` optionnel : absent ⇒ inchangé,
  // chaîne vide ⇒ effacé. L'IBAN n'est JAMAIS écrit dans l'audit (rédigé en amont).
  router.put('/:crmuserId', async (c) => {
    const crmuserId = Number(c.req.param('crmuserId'));
    if (!Number.isInteger(crmuserId) || crmuserId <= 0) return c.json({ error: 'crmuserId invalide' }, 400);

    const body = await c.req.json().catch(() => null) as
      { vat_eligible?: boolean; iban?: string; id_affiliate?: number } | null;
    if (!body || typeof body.vat_eligible !== 'boolean') {
      return c.json({ error: 'vat_eligible requis (boolean)' }, 400);
    }

    let iban: string | null | undefined;
    if (typeof body.iban === 'string') {
      const trimmed = body.iban.trim();
      if (trimmed === '') {
        iban = null;                       // effacement explicite
      } else {
        const norm = normalizeIban(trimmed);
        if (!norm) return c.json({ error: 'IBAN invalide' }, 400);
        iban = norm;
      }
    }

    await repo.upsert(crmuserId, {
      idAffiliate: body.id_affiliate,
      vatEligible: body.vat_eligible,
      ...(iban !== undefined ? { iban } : {}),
      updatedBy:   c.get('identity')?.name ?? null,
    });
    return c.json({ ok: true });
  });

  return router;
}
