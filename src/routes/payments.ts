import { Hono } from 'hono';
import { z } from 'zod';
import { zValidator } from '@hono/zod-validator';
import { canManage, PERM, type HonoEnv, type Identity } from '../middleware/auth';
import { requirePermission } from '../middleware/guards';
import type { StatementService } from '../application/statement-service';
import type { BillingRepository } from '../infrastructure/db/billing-repository';
import { COMPANY_KEYS, type CompanyAccountRepository } from '../infrastructure/db/company-account-repository';
import type { CompanyAccountKey } from '../infrastructure/db/schema';
import { normalizeIban, normalizeBic } from '../lib/iban';
import type { CrmClient } from '../infrastructure/crm-client';
import type { StatementStatus } from '../domain/statement-status';
import { buildSepaXml, newSepaBatchId, type SepaDebtor, type SepaPayment } from '../application/sepa';
import { round2, TVA_RATE } from '../lib/money';
import type { AdvanceRepository } from '../infrastructure/db/advance-repository';

type PayableRow = {
  id: number; commercialId: number; commercialName: string;
  totalHt: number; vatEligible: boolean; amount: number;
  iban: string | null; bic: string | null; billingName: string | null;
  invoicePath: string | null; invoiceReviewedAt: string | null;
  sepaBatchId: string | null; sepaAt: string | null; sepaPayer: 'internal' | 'affiliate' | null;
};

// Paiement des commissions. Réservé au DAF (SoD : seul habilité à déclencher les
// virements). Flux avec état intermédiaire anti-double-virement :
//   accepted → [export SEPA]  → paying (« Envoyé à la banque »)
//   paying   → [confirmation] → paid
//   paying   → [rejet banque] → accepted (revert)
// L'export ne pioche QUE dans `accepted` → un relevé déjà exporté (paying) ne peut plus
// repartir. Le re-téléchargement rejoue le MÊME lot (même MsgId) sans nouvel export.
export function paymentsRouter(service: StatementService, billingRepo: BillingRepository, fallbackCompany: SepaDebtor, crm: CrmClient, advanceRepo: AdvanceRepository, companyRepo: CompanyAccountRepository) {
  const router = new Hono<HonoEnv>();

  // Paiements = permission fees.payments (rôle global DAF, ownership sur tout).
  router.use('*', requirePermission(PERM.PAYMENTS));

  // Compte débiteur : la BASE d'abord (configurable dans l'écran Paiements), les secrets
  // Cloudflare COMPANY_* en REPLI. Résolu à chaque requête, donc un changement prend effet
  // immédiatement, sans redéploiement.
  async function resolveCompany(key: CompanyAccountKey): Promise<SepaDebtor & { source: 'db' | 'secret' }> {
    const row = await companyRepo.get(key);
    if (row?.iban && row?.bic) return { name: row.name, iban: row.iban, bic: row.bic, source: 'db' };
    return { ...fallbackCompany, source: 'secret' };
  }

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
        sepaPayer:      s.sepaPayer ?? null,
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
  // `deducted` = prélèvement d'avance par relevé : le virement part DIMINUÉ d'autant. Une ligne
  // intégralement absorbée (net 0) est exclue du fichier — la banque rejette un InstdAmt ≤ 0 —
  // mais reste basculée en `paying` : elle est réglée par compensation de l'avance.
  // `debtor` = compte débiteur RÉSOLU par l'appelant (base d'abord, secrets en repli).
  function sepaResponse(debtor: SepaDebtor, rows: PayableRow[], batch: { msgId: string; at: Date }, deducted?: Map<number, number>): Response {
    const payments: SepaPayment[] = [...rows]
      .sort((a, b) => a.id - b.id)
      .map(r => ({ row: r, net: round2(r.amount - (deducted?.get(r.id) ?? 0)) }))
      .filter(({ net }) => net > 0)
      .map(({ row: r, net }) => ({
      name:       r.billingName || r.commercialName,
      iban:       r.iban as string,
      bic:        r.bic,
      amount:     net,
      remittance: `Commission releve ${r.id} - ${r.billingName || r.commercialName}`,
    }));
    const xml = buildSepaXml(debtor, payments, batch);
    return new Response(xml, {
      status: 200,
      headers: {
        'Content-Type':        'application/xml; charset=utf-8',
        'Content-Disposition': `attachment; filename="virements-${batch.msgId}.xml"`,
      },
    });
  }

  // Liste : « à exporter » (accepted) + « envoyés à la banque » (paying, avec le lot).
  // Chaque ligne porte le SOLDE d'avance du bénéficiaire (ce que le DAF peut prélever) et,
  // pour les lots déjà partis, le prélèvement réellement appliqué.
  router.get('/pending', async (c) => {
    const identity = c.get('identity');
    const entities = await companyRepo.findAll();
    const [toExport, sending, balances] = await Promise.all([
      payableRows(identity, 'approved'),   // validés au 2e contrôle DAF — à exporter (facture attendue)
      payableRows(identity, 'paying'),
      advanceRepo.balances(),
    ]);
    const balanceOf = new Map(balances.map(b => [b.crmuserId, b.balance]));
    const applied   = await advanceRepo.deductionsByStatement(sending.map(r => r.id));
    return c.json({
      // Les DEUX entités payeuses (IBAN jamais en clair : 4 derniers chiffres seulement).
      // `source: 'secret'` = pas encore saisie dans l'UI → le SEPA retombe sur COMPANY_* .
      companies: COMPANY_KEYS.map(key => {
        const row      = entities.find(e => e.key === key);
        const fallback = !row && !!(fallbackCompany.iban && fallbackCompany.bic);
        return {
          key,
          name:       row?.name ?? (fallback ? fallbackCompany.name : null),
          configured: !!row || fallback,
          iban_last4: row?.iban ? row.iban.slice(-4) : (fallback ? fallbackCompany.iban.slice(-4) : null),
          bic:        row?.bic ?? (fallback ? fallbackCompany.bic : null),
          source:     row ? 'db' as const : 'secret' as const,
          updated_at: row?.updatedAt ?? null,
          updated_by: row?.updatedBy ?? null,
        };
      }),
      toExport: toExport.map(r => ({ ...publicRow(r), advance_balance: balanceOf.get(r.commercialId) ?? 0 })),
      sending:  sending.map(r => ({
        ...publicRow(r),
        sepa_batch_id:    r.sepaBatchId,
        sepa_at:          r.sepaAt,
        sepa_payer:       r.sepaPayer,      // entité qui a payé CE lot (null = export pré-multi-entités)
        advance_deducted: applied.get(r.id) ?? 0,
      })),
    });
  });

  // ── Compte débiteur de l'entreprise ────────────────────────────────────────────
  // ⚠️ SENSIBLE : modifier cet IBAN redirige TOUS les virements de commissions (fraude au faux
  // virement). Garde-fous : permission `fees.payments` (déjà posée sur le routeur), validation
  // mod-97 de l'IBAN, IBAN jamais relu en clair (4 derniers chiffres), et trace d'audit portant
  // `iban_last4` — la clé `iban` étant rédigée par l'audit, on journalise les 4 derniers chiffres
  // pour garder un trail exploitable sans écrire d'IBAN complet dans audit_log.
  const companySchema = z.object({
    name: z.string().trim().min(1).max(140),
    iban: z.string().trim().min(1),
    bic:  z.string().trim().min(1),
  });

  router.put('/company/:key', zValidator('json', companySchema), async (c) => {
    const key = c.req.param('key') as CompanyAccountKey;
    if (!COMPANY_KEYS.includes(key)) return c.json({ error: 'Entité inconnue' }, 400);
    const { name, iban, bic } = c.req.valid('json');
    const normIban = normalizeIban(iban);
    if (!normIban) return c.json({ error: 'IBAN invalide' }, 400);
    const normBic = normalizeBic(bic);
    if (!normBic)  return c.json({ error: 'BIC invalide (8 ou 11 caractères)' }, 400);

    const identity = c.get('identity');
    const before   = await companyRepo.get(key);
    await companyRepo.upsert(key, { name, iban: normIban, bic: normBic }, identity?.name ?? null);
    return c.json({
      ok: true,
      key,
      // Volontairement exposé : permet au journal d'audit de tracer le CHANGEMENT de compte
      // (ancien → nouveau) sans jamais contenir un IBAN complet.
      iban_last4:      normIban.slice(-4),
      previous_last4:  before?.iban ? before.iban.slice(-4) : null,
    });
  });

  const idsSchema   = z.object({ statementIds: z.array(z.number().int().positive()).min(1) });
  const batchSchema = z.object({ batchId: z.string().min(1) });
  // Export SEPA : le DAF peut joindre un prélèvement d'avance par relevé (montant > 0, en euros).
  const sepaSchema  = idsSchema.extend({
    deductions: z.array(z.object({
      statementId: z.number().int().positive(),
      amount:      z.number().positive(),
    })).optional(),
    // Entité payeuse CHOISIE par le DAF (un pain.001 ne porte qu'UN débiteur, donc un lot = une
    // entité). Absent = 'internal' (compatibilité avec les appels antérieurs).
    payer: z.enum(['internal', 'affiliate']).optional(),
  });

  // Génère le fichier SEPA pour les relevés sélectionnés ET les bascule accepted → paying
  // (traçage du lot). Un relevé déjà exporté n'est plus `accepted` → jamais ré-exporté.
  router.post('/sepa', zValidator('json', sepaSchema), async (c) => {
    const payer   = c.req.valid('json').payer ?? 'internal';
    const company = await resolveCompany(payer);
    if (!company.iban || !company.bic) {
      return c.json({ error: "Compte débiteur de l'entreprise non configuré — renseignez-le dans l'écran Paiements" }, 503);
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
    const moved    = new Set(await service.markPaying(rows.map(r => r.id), batchId, at.toISOString(), payer));
    const exported = rows.filter(r => moved.has(r.id));
    if (exported.length === 0) return c.json({ error: 'Ces relevés ont déjà été exportés' }, 409);

    // Prélèvements d'avance demandés par le DAF, appliqués aux relevés RÉELLEMENT exportés.
    // Chaque montant est plafonné par le SOLDE du commercial (suivi en cumulé : plusieurs
    // relevés du même bénéficiaire ne peuvent pas prélever deux fois la même avance) ET par le
    // montant du virement (on ne verse jamais un montant négatif).
    const requested = new Map((c.req.valid('json').deductions ?? []).map(d => [d.statementId, d.amount]));
    const deducted  = new Map<number, number>();
    if (requested.size > 0) {
      const remaining = new Map<number, number>();
      for (const r of exported) {
        if (!remaining.has(r.commercialId)) remaining.set(r.commercialId, await advanceRepo.balanceFor(r.commercialId));
      }
      for (const r of exported) {
        const want = requested.get(r.id) ?? 0;
        if (want <= 0) continue;
        const take = round2(Math.min(want, remaining.get(r.commercialId) ?? 0, r.amount));
        if (take <= 0) continue;
        remaining.set(r.commercialId, round2((remaining.get(r.commercialId) ?? 0) - take));
        deducted.set(r.id, take);
        await advanceRepo.create({
          crmuserId:      r.commercialId,
          commercialName: r.commercialName,
          label:          `Prélèvement sur avance — relevé #${r.id}`,
          amount:         -take,      // négatif : consomme l'avance
          statementId:    r.id,       // lien → relâché si le virement est annulé (revert)
          createdBy:      identity.id,
        });
      }
    }

    // Tout absorbé par les avances → aucun virement à émettre (un lot SEPA vide est invalide).
    // Les relevés restent `paying` : ils sont réglés par compensation, le DAF les confirmera.
    const toTransfer = exported.filter(r => round2(r.amount - (deducted.get(r.id) ?? 0)) > 0);
    if (toTransfer.length === 0) {
      return c.json({
        noTransfer: true,
        absorbed:   exported.length,
        message:    'Aucun virement à émettre : ces paiements sont intégralement absorbés par les avances.',
      }, 200);
    }

    return sepaResponse(company, exported, { msgId: batchId, at }, deducted);
  });

  // Re-télécharge un lot DÉJÀ exporté (relevés `paying`) : même MsgId → la banque dédupe,
  // pas de double-virement si le DAF avait perdu le fichier.
  router.post('/sepa/redownload', zValidator('json', batchSchema), async (c) => {
    const identity = c.get('identity');
    const batchId = c.req.valid('json').batchId;
    const rows    = (await payableRows(identity, 'paying')).filter(r => r.sepaBatchId === batchId);
    if (rows.length === 0) return c.json({ error: 'Lot introuvable ou déjà réglé' }, 404);
    // Entité FIGÉE à l'export d'origine (null = lot antérieur au multi-entités → 'internal').
    const company = await resolveCompany(rows[0].sepaPayer ?? 'internal');
    if (!company.iban || !company.bic) {
      return c.json({ error: "Compte débiteur de l'entreprise non configuré — renseignez-le dans l'écran Paiements" }, 503);
    }
    const at = new Date(rows[0].sepaAt as string);
    // Rejoue le lot À L'IDENTIQUE : on ré-applique les prélèvements d'avance déjà enregistrés
    // (sans en créer de nouveaux) → même MsgId ET mêmes montants que le fichier d'origine.
    const deducted = await advanceRepo.deductionsByStatement(rows.map(r => r.id));
    return sepaResponse(company, rows, { msgId: batchId, at }, deducted);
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
    const released: number[] = [];
    for (const id of requested) {
      const st = await service.findById(id);
      if (!st || !canManage(identity, { commercialId: st.commercialId })) { skipped.push(id); continue; }
      const ok = await service.revertPaying(id);
      if (ok) { reverted++; released.push(id); } else skipped.push(id);
    }
    // Le virement n'a pas eu lieu → l'avance n'a pas été consommée : on relâche les
    // prélèvements nés de ces relevés, le solde du commercial remonte d'autant.
    await advanceRepo.releaseForStatements(released);
    return c.json({ ok: skipped.length === 0, reverted, skipped });
  });

  return router;
}
