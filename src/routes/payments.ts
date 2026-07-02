import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { inScope, type HonoEnv, type Scope } from '../middleware/auth';
import type { StatementService } from '../application/statement-service';
import type { BillingRepository } from '../infrastructure/db/billing-repository';
import type { CrmClient } from '../infrastructure/crm-client';
import { buildSepaXml, type SepaDebtor, type SepaPayment } from '../application/sepa';
import { round2, TVA_RATE } from '../lib/money';

type PayableRow = {
  id: number; commercialId: number; commercialName: string;
  totalHt: number; vatEligible: boolean; amount: number;
  iban: string | null; bic: string | null; billingName: string | null;
};

// Paiement des commissions. Réservé au DAF (SoD : seul habilité à déclencher les
// virements). Flux : relevés `accepted` → fichier SEPA pain.001 → marquer `paid`.
export function paymentsRouter(service: StatementService, billingRepo: BillingRepository, company: SepaDebtor, crm: CrmClient) {
  const router = new Hono<HonoEnv>();

  router.use('*', async (c, next) => {
    if (!c.get('identity')?.canPay) return c.json({ error: 'Réservé au rôle DAF' }, 403);
    return next();
  });

  // Relevés acceptés DU PÉRIMÈTRE → lignes payables (montant = TTC si assujetti, sinon HT).
  async function payableRows(scope: Scope): Promise<PayableRow[]> {
    const accepted = (await service.findAll()).filter(s => s.status === 'accepted' && inScope(scope, s.idAffiliate));
    const billing  = new Map((await billingRepo.findAll()).map(b => [b.crmuserId, b]));
    return accepted.map(s => {
      const b   = billing.get(s.commercialId);
      // TVA figée au dépôt de facture (snapshot relevé) → sinon live billing_info.
      const vat = s.vatEligible ?? b?.vatEligible ?? true;
      return {
        id:             s.id,
        commercialId:   s.commercialId,
        commercialName: s.commercialName,
        totalHt:        s.total,
        vatEligible:    vat,
        amount:         round2(vat ? s.total * TVA_RATE : s.total),
        iban:           b?.iban ?? null,
        bic:            b?.bic ?? null,
        billingName:    b?.billingName ?? null,
      };
    })
    // Garde-fou frontière : un relevé à montant ≤ 0 (ex. ligne manuelle négative qui
    // ramène le total à 0/négatif) ne doit JAMAIS entrer dans le SEPA — un InstdAmt /
    // CtrlSum négatif fait rejeter TOUT le lot par la banque. Il reste `accepted` (non payé).
    .filter(r => r.amount > 0);
  }

  // Liste « à payer » (IBAN masqué). Les payés sans IBAN sont signalés.
  router.get('/pending', async (c) => {
    const rows = await payableRows(c.get('identity').scope);
    return c.json({
      company: { name: company.name, configured: !!company.iban },
      data: rows.map(r => ({
        id: r.id, commercial_id: r.commercialId, commercial_name: r.commercialName,
        total_ht: r.totalHt, vat_eligible: r.vatEligible, amount: r.amount,
        iban_last4: r.iban ? r.iban.slice(-4) : null, has_iban: !!r.iban,
      })),
    });
  });

  const idsSchema = z.object({ statementIds: z.array(z.number().int().positive()).min(1) });

  // Génère le fichier SEPA pour les relevés sélectionnés (tous doivent avoir un IBAN).
  router.post('/sepa', zValidator('json', idsSchema), async (c) => {
    if (!company.iban || !company.bic) {
      return c.json({ error: "Compte débiteur de l'entreprise non configuré (COMPANY_IBAN/BIC)" }, 503);
    }
    const ids  = new Set(c.req.valid('json').statementIds);
    const rows = (await payableRows(c.get('identity').scope)).filter(r => ids.has(r.id));
    if (rows.length === 0) return c.json({ error: 'Aucun relevé accepté correspondant' }, 400);
    const missing = rows.filter(r => !r.iban);
    if (missing.length) return c.json({ error: 'IBAN manquant', payees: missing.map(m => m.commercialName) }, 400);

    const payments: SepaPayment[] = rows.map(r => ({
      name:       r.billingName || r.commercialName,   // raison sociale si fournie, sinon le nom CRM
      iban:       r.iban as string,
      bic:        r.bic,
      amount:     r.amount,
      remittance: `Commission releve ${r.id}`,
    }));
    const xml = buildSepaXml(company, payments);
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type':        'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="virements-commissions-${Date.now()}.xml"`,
      },
    });
  });

  // Marque les relevés sélectionnés comme payés (accepted → paid, facture requise,
  // dans le périmètre). Transition ATOMIQUE (anti double-paiement) ; les ids non
  // payables sont renvoyés dans `skipped` (plus de swallow silencieux).
  //
  // CRM D'ABORD : on pose `fee_status=1` sur les projets côté CRM AVANT de marquer payé.
  // Si l'appel CRM échoue → on ne marque RIEN payé → les relevés restent `accepted` →
  // le DAF re-clique « Payer » (l'UPDATE CRM est idempotent, rejouable sans risque). Le
  // virement SEPA étant manuel, ce bookkeeping peut attendre sans incohérence.
  router.post('/mark-paid', zValidator('json', idsSchema), async (c) => {
    const scope     = c.get('identity').scope;
    const requested = c.req.valid('json').statementIds;

    // 1. Éligibilité (facture + périmètre). Les autres → skipped, pas de flag CRM ni paiement.
    const skipped:  number[] = [];
    const eligible: number[] = [];
    for (const id of requested) {
      const st = await service.findById(id);
      if (!st || !st.invoicePath || !inScope(scope, st.idAffiliate)) { skipped.push(id); continue; }
      eligible.push(id);
    }

    // 2. CRM d'abord : flag des devis des relevés éligibles (le CRM remonte au projet).
    //    Échec → rien n'est payé.
    if (eligible.length > 0) {
      const estimateIds = await service.estimateIdsForStatements(eligible);
      if (estimateIds.length > 0) {
        try {
          await crm.post('/projects/fee-status', { ids: estimateIds });
        } catch {
          return c.json({
            ok: false, paid: 0, skipped: requested, crmError: true,
            error: 'Échec de la mise à jour CRM (fee_status). Aucun relevé marqué payé — réessayez « Payer ».',
          }, 502);
        }
      }
    }

    // 3. CRM OK → transition atomique accepted → paid (conditionnelle : 2 clics concurrents → un seul passe).
    let paid = 0;
    for (const id of eligible) {
      const ok = await service.transition(id, 'accepted', 'paid');
      if (ok) paid++; else skipped.push(id);
    }
    return c.json({ ok: skipped.length === 0, paid, skipped });
  });

  return router;
}
