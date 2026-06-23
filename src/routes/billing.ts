import { Hono } from 'hono';
import type { BillingRepository } from '../infrastructure/db/billing-repository';
import type { HonoEnv } from '../middleware/auth';

// Validation IBAN basique (pays + clé + 10..30 alphanum, espaces tolérés).
function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban) ? iban : null;
}

// Facturation : chaque commercial/affilié renseigne SES propres infos (IBAN +
// statut TVA). Tout est scopé sur le crmuser_id résolu du token — jamais un param.
export function billingRouter(repo: BillingRepository) {
  const router = new Hono<HonoEnv>();

  // Mes infos (IBAN masqué + statut TVA). Défauts si rien d'enregistré.
  router.get('/me', async (c) => {
    const id = c.get('identity')?.id ?? 0;
    if (id <= 0) return c.json({ error: 'Aucun compte CRM lié' }, 403);
    const b = await repo.findByCrmuser(id);
    return c.json({
      vat_eligible: b ? b.vatEligible : true,
      iban_last4:   b?.iban ? b.iban.slice(-4) : null,
      has_iban:     !!b?.iban,
      updated_at:   b?.updatedAt ?? null,
    });
  });

  // Mise à jour de MES infos. `iban` absent ⇒ inchangé ; vide ⇒ effacé.
  // L'IBAN n'est JAMAIS écrit dans l'audit (rédigé par auditMiddleware).
  router.put('/me', async (c) => {
    const identity = c.get('identity');
    const id = identity?.id ?? 0;
    if (id <= 0) return c.json({ error: 'Aucun compte CRM lié' }, 403);

    const body = await c.req.json().catch(() => null) as
      { vat_eligible?: boolean; iban?: string } | null;
    if (!body || typeof body.vat_eligible !== 'boolean') {
      return c.json({ error: 'vat_eligible requis (boolean)' }, 400);
    }

    let iban: string | null | undefined;
    if (typeof body.iban === 'string') {
      const trimmed = body.iban.trim();
      if (trimmed === '') {
        iban = null;
      } else {
        const norm = normalizeIban(trimmed);
        if (!norm) return c.json({ error: 'IBAN invalide' }, 400);
        iban = norm;
      }
    }

    const idAffiliate = Number((identity?.claims as Record<string, unknown> | undefined)?.id_affiliate ?? 0) || 0;
    await repo.upsert(id, {
      idAffiliate,
      vatEligible: body.vat_eligible,
      ...(iban !== undefined ? { iban } : {}),
      updatedBy:   identity?.name ?? null,
    });
    return c.json({ ok: true });
  });

  return router;
}
