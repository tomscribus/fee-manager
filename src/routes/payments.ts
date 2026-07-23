import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { canManage, PERM, type HonoEnv, type Identity } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import type { StatementService } from '../application/statement-service';
import type { BillingRepository } from '../infrastructure/db/billing-repository';
import type { CrmClient } from '../infrastructure/crm-client';
import type { StatementStatus } from '../domain/statement-status';
import { buildSepaXml, newSepaBatchId, type SepaDebtor, type SepaPayment } from '../application/sepa';
import { round2, TVA_RATE } from '../lib/money';

type PayableRow = {
  id: number; commercialId: number; commercialName: string;
  totalHt: number; vatEligible: boolean; amount: number;
  iban: string | null; bic: string | null; billingName: string | null;
  invoicePath: string | null; invoiceReviewedAt: string | null;
  sepaBatchId: string | null; sepaAt: string | null;
};

// Paiement des commissions. Réservé au DAF (SoD : seul habilité à déclencher les
// virements). Flux avec état intermédiaire anti-double-virement :
//   accepted → [export SEPA]  → paying (« Envoyé à la banque »)
//   paying   → [confirmation] → paid
//   paying   → [rejet banque] → accepted (revert)
// L'export ne pioche QUE dans `accepted` → un relevé déjà exporté (paying) ne peut plus
// repartir. Le re-téléchargement rejoue le MÊME lot (même MsgId) sans nouvel export.
export function paymentsRouter(service: StatementService, billingRepo: BillingRepository, company: SepaDebtor, crm: CrmClient) {
  const router = new Hono<HonoEnv>();

  // Paiements = permission fees.payments (rôle global DAF, ownership sur tout).
  router.use('*', requirePermission(PERM.PAYMENTS));

  // Relevés d'un STATUT donné DU PÉRIMÈTRE → lignes payables (montant = TTC si assujetti,
  // sinon HT). Garde-fou frontière : montant ≤ 0 exclu (un InstdAmt/CtrlSum négatif fait
  // rejeter TOUT le lot par la banque).
  async function payableRows(identity: Identity, status: StatementStatus): Promise<PayableRow[]> {
    const list    = (await service.findAll()).filter(s => s.status === status && canManage(identity, { commercialId: s.commercialId }));
    const billing = new Map((await billingRepo.findAll()).map(b => [b.crmuserId, b]));
    return list.map(s => {
      const b   = billing.get(s.commercialId);
      const vat = s.vatEligible ?? b?.vatEligible ?? true;   // TVA figée au dépôt facture, sinon live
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
        invoicePath:    s.invoicePath ?? null,
        invoiceReviewedAt: s.invoiceReviewedAt ?? null,
        sepaBatchId:    s.sepaBatchId ?? null,
        sepaAt:         s.sepaAt ?? null,
      };
    }).filter(r => r.amount > 0);
  }

  const publicRow = (r: PayableRow) => ({
    id: r.id, commercial_id: r.commercialId, commercial_name: r.commercialName,
    total_ht: r.totalHt, vat_eligible: r.vatEligible, amount: r.amount,
    iban_last4: r.iban ? r.iban.slice(-4) : null, has_iban: !!r.iban,
    has_invoice: !!r.invoicePath, invoice_reviewed: !!r.invoiceReviewedAt,
  });

  // Fichier SEPA d'un ensemble de lignes (triées par id pour un EndToEndId stable) et d'un lot.
  function sepaResponse(rows: PayableRow[], batch: { msgId: string; at: Date }): Response {
    const payments: SepaPayment[] = [...rows].sort((a, b) => a.id - b.id).map(r => ({
      name:       r.billingName || r.commercialName,
      iban:       r.iban as string,
      bic:        r.bic,
      amount:     r.amount,
      remittance: `Commission releve ${r.id} - ${r.billingName || r.commercialName}`,
    }));
    const xml = buildSepaXml(company, payments, batch);
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type':        'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="virements-${batch.msgId}.xml"`,
      },
    });
  }

  // Liste : « à exporter » (accepted) + « envoyés à la banque » (paying, avec le lot).
  router.get('/pending', async (c) => {
    const identity = c.get('identity');
    const [toExport, sending] = await Promise.all([
      payableRows(identity, 'approved'),   // validés au 2e contrôle DAF — à exporter (facture attendue)
      payableRows(identity, 'paying'),
    ]);
    return c.json({
      company:  { name: company.name, configured: !!company.iban },
      toExport: toExport.map(publicRow),
      sending:  sending.map(r => ({ ...publicRow(r), sepa_batch_id: r.sepaBatchId, sepa_at: r.sepaAt })),
    });
  });

  const idsSchema   = z.object({ statementIds: z.array(z.number().int().positive()).min(1) });
  const batchSchema = z.object({ batchId: z.string().min(1) });

  // Génère le fichier SEPA pour les relevés sélectionnés ET les bascule accepted → paying
  // (traçage du lot). Un relevé déjà exporté n'est plus `accepted` → jamais ré-exporté.
  router.post('/sepa', zValidator('json', idsSchema), async (c) => {
    if (!company.iban || !company.bic) {
      return c.json({ error: "Compte débiteur de l'entreprise non configuré (COMPANY_IBAN/BIC)" }, 503);
    }
    const identity = c.get('identity');
    const ids   = new Set(c.req.valid('json').statementIds);
    const rows  = (await payableRows(identity, 'approved')).filter(r => ids.has(r.id));
    if (rows.length === 0)  return c.json({ error: 'Aucun relevé approuvé correspondant' }, 400);
    // Facture DÉFINITIVE requise avant tout virement (déposée sur 'approved' par le commercial).
    const noInvoice = rows.filter(r => !r.invoicePath);
    if (noInvoice.length)   return c.json({ error: 'Facture non déposée', payees: noInvoice.map(m => m.commercialName) }, 400);
    // …et VALIDÉE par le contrôle de gestion (revue explicite de la facture).
    const unreviewed = rows.filter(r => !r.invoiceReviewedAt);
    if (unreviewed.length)  return c.json({ error: 'Facture non validée par le contrôle de gestion', payees: unreviewed.map(m => m.commercialName) }, 400);
    const missing = rows.filter(r => !r.iban);
    if (missing.length)     return c.json({ error: 'IBAN manquant', payees: missing.map(m => m.commercialName) }, 400);

    // Transition atomique accepted → paying + stamp du lot ; on ne met dans le fichier que
    // les relevés RÉELLEMENT basculés (deux exports concurrents → un seul les emporte).
    const batchId  = newSepaBatchId();
    const at       = new Date();
    const moved    = new Set(await service.markPaying(rows.map(r => r.id), batchId, at.toISOString()));
    const exported = rows.filter(r => moved.has(r.id));
    if (exported.length === 0) return c.json({ error: 'Ces relevés ont déjà été exportés' }, 409);

    return sepaResponse(exported, { msgId: batchId, at });
  });

  // Re-télécharge un lot DÉJÀ exporté (relevés `paying`) : même MsgId → la banque dédupe,
  // pas de double-virement si le DAF avait perdu le fichier.
  router.post('/sepa/redownload', zValidator('json', batchSchema), async (c) => {
    if (!company.iban || !company.bic) {
      return c.json({ error: "Compte débiteur de l'entreprise non configuré (COMPANY_IBAN/BIC)" }, 503);
    }
    const identity = c.get('identity');
    const batchId = c.req.valid('json').batchId;
    const rows    = (await payableRows(identity, 'paying')).filter(r => r.sepaBatchId === batchId);
    if (rows.length === 0) return c.json({ error: 'Lot introuvable ou déjà réglé' }, 404);
    const at = new Date(rows[0].sepaAt as string);
    return sepaResponse(rows, { msgId: batchId, at });
  });

  // Confirme le virement : paying → paid (transition ATOMIQUE, facture requise, périmètre).
  // CRM D'ABORD : pose `fee_status=paid` sur les projets AVANT de marquer payé ; échec CRM
  // → rien n'est marqué → le DAF re-clique (UPDATE CRM idempotent).
  router.post('/mark-paid', zValidator('json', idsSchema), async (c) => {
    const identity = c.get('identity');
    const requested = c.req.valid('json').statementIds;

    const skipped:  number[] = [];
    const eligible: number[] = [];
    for (const id of requested) {
      const st = await service.findById(id);
      if (!st || st.status !== 'paying' || !st.invoicePath || !canManage(identity, { commercialId: st.commercialId })) { skipped.push(id); continue; }
      eligible.push(id);
    }

    if (eligible.length > 0) {
      const estimateIds = await service.estimateIdsForStatements(eligible);
      if (estimateIds.length > 0) {
        try {
          await crm.post('/projects/fee-status', { ids: estimateIds });
        } catch {
          return c.json({
            ok: false, paid: 0, skipped: requested, crmError: true,
            error: 'Échec de la mise à jour CRM (fee_status). Aucun relevé marqué payé — réessayez.',
          }, 502);
        }
      }
    }

    let paid = 0;
    for (const id of eligible) {
      const ok = await service.transition(id, 'paying', 'paid');
      if (ok) paid++; else skipped.push(id);
    }
    return c.json({ ok: skipped.length === 0, paid, skipped });
  });

  // Annule l'envoi d'un lot rejeté par la banque : paying → accepted (efface le lot) →
  // ré-export propre. Conditionnel sur `paying` (ne défait jamais un relevé payé).
  router.post('/revert', zValidator('json', idsSchema), async (c) => {
    const identity = c.get('identity');
    const requested = c.req.valid('json').statementIds;
    let reverted = 0;
    const skipped: number[] = [];
    for (const id of requested) {
      const st = await service.findById(id);
      if (!st || !canManage(identity, { commercialId: st.commercialId })) { skipped.push(id); continue; }
      const ok = await service.revertPaying(id);
      if (ok) reverted++; else skipped.push(id);
    }
    return c.json({ ok: skipped.length === 0, reverted, skipped });
  });

  return router;
}
