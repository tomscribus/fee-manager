// Fige les TRANSITIONS de statut (actions du commercial + enum admin) avant de
// brancher la machine d'états centralisée (canTransition / ADMIN_SETTABLE).
import { test, expect } from 'bun:test';
import { eq } from 'drizzle-orm';
import { commissionStatements, billingInfo, feeItems } from '../infrastructure/db/schema';
import type { StatementStatus } from '../domain/statement-status';
import type { InvoiceBackend } from './statements';
import { makeApp, req, body, COMMERCIAL, ADMIN, DAF, MGR, CONTROLLER } from '../test-helpers/harness';

// Relevé seedé dans un statut donné, propriété du commercial 42 (COMMERCIAL).
async function seed(status: StatementStatus, extra: Record<string, unknown> = {}) {
  const { app, db } = makeApp();
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status, total: 100, ...extra },
  ).returning();
  return { app, id: s.id, db };
}

test('accept : refusé si pas validé (generated → 400)', async () => {
  const { app, id } = await seed('generated', { invoicePath: 'x.pdf' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL)).status).toBe(400);
});

test('accept : refusé si pas d\'IBAN (validated sans coordonnées → 400)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL)).status).toBe(400);
});

// Nouveau flux : le commercial accepte SANS facture (elle se dépose sur 'approved', après le 2e
// contrôle DAF). Exigés : IBAN + entité juridique (billing_name). Le BIC n'est PAS requis (IBAN-only).
test('accept : OK avec IBAN + entité juridique, sans BIC (→ 200)', async () => {
  const { app, id, db } = await seed('validated');   // pas d'invoicePath
  await db.insert(billingInfo).values({ crmuserId: 42, iban: 'FR7600000000000000000000000', billingName: 'ACME SARL' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL)).status).toBe(200);
});

test('accept : refusé si IBAN mais PAS d\'entité juridique (→ 400)', async () => {
  const { app, id, db } = await seed('validated');
  await db.insert(billingInfo).values({ crmuserId: 42, iban: 'FR7600000000000000000000000' });   // pas de billing_name
  const res = await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL);
  expect(res.status).toBe(400);
  expect((await body<{ error: string }>(res)).error).toMatch(/entité juridique/i);
});

test('refuse : OK si validé (→ 200)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, { comment: 'non' })).status).toBe(200);
});

test('refuse : refusé si pas validé (generated → 400)', async () => {
  const { app, id } = await seed('generated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, { comment: 'non' })).status).toBe(400);
});

test('refuse : ni motif ni ligne → 400', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, {})).status).toBe(400);
});

test('delete ligne : OK sur relevé éditable (→ 204, total recalculé)', async () => {
  const { app, id, db } = await seed('generated', { total: 500 });
  const [it] = await db.insert(feeItems).values({ statementId: id, type: 'manual', label: 'L', amount: 500, payable: true }).returning();
  expect((await req(app, 'DELETE', `/api/statements/${id}/fee-items/${it.id}`, MGR)).status).toBe(204);
  const [gone] = await db.select().from(feeItems).where(eq(feeItems.id, it.id));
  expect(gone).toBeUndefined();
  const [st] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(st.total).toBe(0);   // recalculé après suppression
});

test('delete ligne : INTERDIT sur relevé validé (non éditable → 400)', async () => {
  const { app, id, db } = await seed('validated');
  const [it] = await db.insert(feeItems).values({ statementId: id, type: 'manual', label: 'L', amount: 500, payable: true }).returning();
  expect((await req(app, 'DELETE', `/api/statements/${id}/fee-items/${it.id}`, MGR)).status).toBe(400);
});

// Bug 1 : le FEE CONTROLLER (fees.control, sans manage) doit pouvoir cocher « vérifié »
// à son 2e contrôle (sinon 403 → l'update optimiste du front se décoche aussitôt).
test('reviewed : le fee controller peut cocher une ligne (200, pas 403)', async () => {
  const { app, id, db } = await seed('accepted');
  const [it] = await db.insert(feeItems).values({ statementId: id, type: 'rule_commission', label: 'L', amount: 500, payable: true }).returning();
  const res = await req(app, 'PATCH', `/api/statements/${id}/fee-items/${it.id}/reviewed`, CONTROLLER, { reviewed: true });
  expect(res.status).toBe(200);
  const [row] = await db.select().from(feeItems).where(eq(feeItems.id, it.id));
  expect(row.reviewed).toBe(true);
});

// Bug 2 : après un refus DAF puis revalidation manager (→ accepted), les coches doivent
// repartir de ZÉRO pour le fee controller (elles ne doivent pas hériter de la revue du manager).
test('reviewed : la revalidation remet les coches à zéro (retour manager → controller)', async () => {
  const { app, id, db } = await seed('contested', { contestedBy: 'daf' });
  const [it] = await db.insert(feeItems).values({ statementId: id, type: 'rule_commission', label: 'L', amount: 500, payable: true, reviewed: true }).returning();
  expect((await req(app, 'PATCH', `/api/statements/${id}/revalidate`, MGR)).status).toBe(200);
  const [row] = await db.select().from(feeItems).where(eq(feeItems.id, it.id));
  expect(row.reviewed).toBe(false);   // coches réinitialisées pour le 2e contrôle
});

test('refuse LIGNE À LIGNE : montant proposé + motif stockés sur la ligne, effacés à la revalidation', async () => {
  const { app, id, db } = await seed('validated');
  const [it] = await db.insert(feeItems).values({ statementId: id, type: 'rule_commission', label: 'L', amount: 500, payable: true, reviewed: true }).returning();
  // Refus détaillé : conteste la ligne avec un montant proposé (600) + motif.
  const res = await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, { lines: [{ itemId: it.id, amount: 600, comment: 'devis oublié' }] });
  expect(res.status).toBe(200);
  let [row] = await db.select().from(feeItems).where(eq(feeItems.id, it.id));
  expect(row.disputeAmount).toBe(600);
  expect(row.disputeComment).toBe('devis oublié');
  expect(row.reviewed).toBe(false);   // coche réinitialisée → re-vérification requise
  // Le manager revalide → contestations effacées.
  expect((await req(app, 'PATCH', `/api/statements/${id}/revalidate`, MGR)).status).toBe(200);
  [row] = await db.select().from(feeItems).where(eq(feeItems.id, it.id));
  expect(row.disputeAmount).toBeNull();
  expect(row.disputeComment).toBeNull();
});

test('status : l\'admin ne peut pas poser "contested" (hors enum → 400)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/status`, ADMIN, { status: 'contested' })).status).toBe(400);
});

// /status contraint à canTransition (l'admin n'a plus d'override libre).
test('status : generated → validated autorisé (→ 200)', async () => {
  const { app, id } = await seed('generated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/status`, ADMIN, { status: 'validated' })).status).toBe(200);
});

test('status : generated → paid INTERDIT (saut de transition → 400)', async () => {
  const { app, id } = await seed('generated', { invoicePath: 'x.pdf' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/status`, ADMIN, { status: 'paid' })).status).toBe(400);
});

test('status : validated → paid INTERDIT (paid vient de accepted → 400)', async () => {
  const { app, id } = await seed('validated', { invoicePath: 'x.pdf' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/status`, ADMIN, { status: 'paid' })).status).toBe(400);
});

test('status : accepted → paid INTERDIT via /status (réservé au DAF /mark-paid) → 400', async () => {
  const { app, id } = await seed('accepted', { invoicePath: 'x.pdf' });
  // 'paid' n'est plus dans ADMIN_SETTABLE_STATUSES → rejeté à la validation. Le
  // paiement passe par /payments/mark-paid (DAF, transition atomique).
  expect((await req(app, 'PATCH', `/api/statements/${id}/status`, ADMIN, { status: 'paid' })).status).toBe(400);
});

// La facture ne se dépose QUE sur 'approved' (après le GO du DAF) : sur un relevé 'accepted'
// (pas encore validé par le DAF) l'upload est refusé.
test('facture : upload INTERDIT sur un relevé accepté → 400 (garde de statut)', async () => {
  const { app, id } = await seed('accepted');
  const res = await req(app, 'POST', `/api/statements/${id}/invoice`, COMMERCIAL);
  expect(res.status).toBe(400);
  expect((await body<{ error: string }>(res)).error).toMatch(/approuvé/i);   // dépôt seulement sur 'approved'
});

// ── Bypass OCR : le DAF débloque une facture recalée ────────────────────────────

// Facture recalée par l'OCR : le commercial voit toujours son 422, mais le fichier est
// GARÉ (pending) pour que le DAF puisse le débloquer — le parcours commercial est inchangé.
test('facture recalée : upload non conforme → 422 ET fichier garé en pending', async () => {
  const backend = {
    store:    async () => 'invoices/pending-42.pdf',
    analyze:  async () => ({ match: false, success: true, statementTotal: 100, discrepancies: ['écart total'], invoiceTotals: { totalHt: null, tva: null, totalTtc: null } }),
    retrieve: async () => null,
  } as unknown as InvoiceBackend;
  const { app, db } = makeApp({ invoiceBackend: backend });
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status: 'approved', total: 100 },
  ).returning();
  const form = new FormData();
  form.append('file', new File(['%PDF-1.4'], 'f.pdf', { type: 'application/pdf' }));
  const res = await app.request(`/api/statements/${s.id}/invoice`, { method: 'POST', headers: { Authorization: `Bearer ${COMMERCIAL}` }, body: form }, { AUTH_MODE: 'dev' });
  expect(res.status).toBe(422);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, s.id));
  expect(row.pendingInvoicePath).toBe('invoices/pending-42.pdf');
  expect(row.invoicePath).toBeNull();   // pas de facture officielle tant que le DAF n'a pas débloqué
});

test('force-validate : DAF débloque une facture recalée (→ 200, pending promu, effacé)', async () => {
  const { app, id, db } = await seed('approved', { pendingInvoicePath: 'invoices/pending-42.pdf' });
  const res = await req(app, 'POST', `/api/statements/${id}/invoice/force-validate`, DAF, { reason: 'PDF scanné, montants OK' });
  expect(res.status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.invoicePath).toBe('invoices/pending-42.pdf');   // promu en facture officielle
  expect(row.pendingInvoicePath).toBeNull();
});

test('force-validate : sans fees.control (manager) est refusé (→ 403)', async () => {
  const { app, id } = await seed('approved', { pendingInvoicePath: 'invoices/pending-42.pdf' });
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/force-validate`, MGR, { reason: 'x' })).status).toBe(403);
});

test('force-validate : le commercial est refusé (→ 403)', async () => {
  const { app, id } = await seed('validated', { pendingInvoicePath: 'invoices/pending-42.pdf' });
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/force-validate`, COMMERCIAL, { reason: 'x' })).status).toBe(403);
});

test('force-validate : refusé si aucune facture en attente (→ 400)', async () => {
  const { app, id } = await seed('approved');
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/force-validate`, DAF, { reason: 'x' })).status).toBe(400);
});

test('force-validate : motif obligatoire (corps vide → 400)', async () => {
  const { app, id } = await seed('approved', { pendingInvoicePath: 'invoices/pending-42.pdf' });
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/force-validate`, DAF, { reason: '' })).status).toBe(400);
});

// ── Revue de la facture par le contrôle de gestion (dernière garde avant export) ──

test('revue facture : DAF valide la facture déposée (→ 200, invoice_reviewed_at posé)', async () => {
  const { app, id, db } = await seed('approved', { invoicePath: 'inv.pdf' });
  const res = await req(app, 'POST', `/api/statements/${id}/invoice/approve`, DAF);
  expect(res.status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.invoiceReviewedAt).not.toBeNull();
});

test('revue facture : refusé sans facture déposée (→ 400)', async () => {
  const { app, id } = await seed('approved');   // pas d'invoicePath
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/approve`, DAF)).status).toBe(400);
});

test('revue facture : sans fees.control (manager) est refusé (→ 403)', async () => {
  const { app, id } = await seed('approved', { invoicePath: 'inv.pdf' });
  expect((await req(app, 'POST', `/api/statements/${id}/invoice/approve`, MGR)).status).toBe(403);
});

test('revue facture : DAF rejette la facture (efface le fichier + motif, reste approved)', async () => {
  const { app, id, db } = await seed('approved', { invoicePath: 'inv.pdf', invoiceReviewedAt: '2026-07-01T00:00:00Z' });
  const res = await req(app, 'POST', `/api/statements/${id}/invoice/reject`, DAF, { comment: 'mauvais SIREN' });
  expect(res.status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('approved');
  expect(row.invoicePath).toBeNull();          // le commercial devra re-déposer
  expect(row.invoiceReviewedAt).toBeNull();
  expect(row.disputeComment).toBe('mauvais SIREN');
});

test('revue facture : un (re)dépôt de facture remet la revue à zéro', async () => {
  const backend = {
    store:    async () => 'invoices/42.pdf',
    analyze:  async () => ({ match: true, success: true, statementTotal: 100, discrepancies: [], invoiceTotals: { totalHt: 100, tva: null, totalTtc: null } }),
    retrieve: async () => null,
  } as unknown as InvoiceBackend;
  const { app, db } = makeApp({ invoiceBackend: backend });
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status: 'approved', total: 100, invoiceReviewedAt: '2026-07-01T00:00:00Z' },
  ).returning();
  const form = new FormData();
  form.append('file', new File(['%PDF-1.4'], 'f.pdf', { type: 'application/pdf' }));
  const res = await app.request(`/api/statements/${s.id}/invoice`, { method: 'POST', headers: { Authorization: `Bearer ${COMMERCIAL}` }, body: form }, { AUTH_MODE: 'dev' });
  expect(res.status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, s.id));
  expect(row.invoicePath).toBe('invoices/42.pdf');
  expect(row.invoiceReviewedAt).toBeNull();     // re-revue obligatoire
});

// ── 2e contrôle DAF (accepted → approved | contested[daf]) + revalidation routée ──

test('approve : DAF valide au 2e contrôle (accepted → approved, → 200)', async () => {
  const { app, id, db } = await seed('accepted');
  expect((await req(app, 'PATCH', `/api/statements/${id}/approve`, DAF)).status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('approved');
});

test('approve : sans fees.control (manager) est refusé (→ 403)', async () => {
  const { app, id } = await seed('accepted');
  expect((await req(app, 'PATCH', `/api/statements/${id}/approve`, MGR)).status).toBe(403);
});

test('approve : refusé si pas accepté (validated → 400)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/approve`, DAF)).status).toBe(400);
});

test('daf-refuse : DAF refuse au 2e contrôle (accepted → contested[daf], → 200)', async () => {
  const { app, id, db } = await seed('accepted');
  expect((await req(app, 'PATCH', `/api/statements/${id}/daf-refuse`, DAF, { comment: 'montant à revoir' })).status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('contested');
  expect(row.contestedBy).toBe('daf');
});

// Revalidation ROUTÉE selon l'origine : refus DAF → 'accepted' DIRECT (commercial NON re-sollicité).
test('revalidate : refus DAF → accepted (le commercial n\'est pas re-sollicité)', async () => {
  const { app, id, db } = await seed('contested', { contestedBy: 'daf', disputeComment: 'x' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/revalidate`, ADMIN)).status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('accepted');
  expect(row.contestedBy).toBeNull();
});

// Revalidation : refus commercial → 'validated' (le commercial re-accepte).
test('revalidate : refus commercial → validated (re-accept)', async () => {
  const { app, id, db } = await seed('contested', { contestedBy: 'commercial', disputeComment: 'x' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/revalidate`, ADMIN)).status).toBe(200);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('validated');
});
