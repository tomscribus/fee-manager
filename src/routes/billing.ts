import { Hono } from 'hono';
import type { BillingRepository } from '../infrastructure/db/billing-repository';
import type { HonoEnv } from '../middleware/auth';

// Validation IBAN basique (pays + clé + 10..30 alphanum, espaces tolérés).
function normalizeIban(raw: string): string | null {
  const iban = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban) ? iban : null;
}
// BIC/SWIFT : 8 ou 11 caractères alphanumériques (majuscules).
function normalizeBic(raw: string): string | null {
  const bic = raw.replace(/\s+/g, '').toUpperCase();
  return /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(bic) ? bic : null;
}

// Facturation : chaque commercial/affilié renseigne SES propres infos (IBAN, BIC,
// raison sociale, statut TVA). Tout est scopé sur le crmuser_id résolu du token.
export function billingRouter(repo: BillingRepository) {
  const router = new Hono<HonoEnv>();

  // Mes infos (IBAN masqué ; BIC + raison sociale en clair). Défauts si rien.
  router.get('/me', async (c) => {
    const id = c.get('identity')?.id ?? 0;
    if (id <= 0) return c.json({ error: 'Aucun compte CRM lié' }, 403);
    const b = await repo.findByCrmuser(id);
    return c.json({
      vat_eligible: b ? b.vatEligible : true,
      iban_last4:   b?.iban ? b.iban.slice(-4) : null,
      has_iban:     !!b?.iban,
      bic:          b?.bic ?? null,
      billing_name: b?.billingName ?? null,
      updated_at:   b?.updatedAt ?? null,
    });
  });

  // Mise à jour de MES infos. Chaque champ absent ⇒ inchangé ; vide ⇒ effacé.
  // L'IBAN n'est JAMAIS écrit dans l'audit (rédigé par auditMiddleware).
  router.put('/me', async (c) => {
    const identity = c.get('identity');
    const id = identity?.id ?? 0;
    if (id <= 0) return c.json({ error: 'Aucun compte CRM lié' }, 403);

    const body = await c.req.json().catch(() => null) as
      { vat_eligible?: boolean; iban?: string; bic?: string; billing_name?: string } | null;
    if (!body || typeof body.vat_eligible !== 'boolean') {
      return c.json({ error: 'vat_eligible requis (boolean)' }, 400);
    }

    let iban: string | null | undefined;
    if (typeof body.iban === 'string') {
      const t = body.iban.trim();
      if (t === '') iban = null;
      else {
        const norm = normalizeIban(t);
        if (!norm) return c.json({ error: 'IBAN invalide' }, 400);
        iban = norm;
      }
    }

    let bic: string | null | undefined;
    if (typeof body.bic === 'string') {
      const t = body.bic.trim();
      if (t === '') bic = null;
      else {
        const norm = normalizeBic(t);
        if (!norm) return c.json({ error: 'BIC invalide (8 ou 11 caractères)' }, 400);
        bic = norm;
      }
    }

    let billingName: string | null | undefined;
    if (typeof body.billing_name === 'string') {
      const t = body.billing_name.trim().slice(0, 140);
      billingName = t === '' ? null : t;
    }

    const idAffiliate = Number((identity?.claims as Record<string, unknown> | undefined)?.id_affiliate ?? 0) || 0;
    await repo.upsert(id, {
      idAffiliate,
      vatEligible: body.vat_eligible,
      ...(iban        !== undefined ? { iban }        : {}),
      ...(bic         !== undefined ? { bic }         : {}),
      ...(billingName !== undefined ? { billingName } : {}),
      updatedBy:   identity?.name ?? null,
    });
    return c.json({ ok: true });
  });

  return router;
}
