// Fige les TRANSITIONS de statut (actions du commercial + enum admin) avant de
// brancher la machine d'états centralisée (canTransition / ADMIN_SETTABLE).
import { test, expect } from 'bun:test';
import { commissionStatements, billingInfo } from '../infrastructure/db/schema';
import type { StatementStatus } from '../domain/statement-status';
import { makeApp, req, body, COMMERCIAL, ADMIN } from '../test-helpers/harness';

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

test('accept : refusé si pas de facture (validated sans facture → 400)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL)).status).toBe(400);
});

test('accept : OK si validé + facture + IBAN/BIC (→ 200)', async () => {
  const { app, id, db } = await seed('validated', { invoicePath: 'x.pdf' });
  // L'accept exige des coordonnées bancaires complètes (virement SEPA).
  await db.insert(billingInfo).values({ crmuserId: 42, iban: 'FR7600000000000000000000000', bic: 'BICXXFRPP' });
  expect((await req(app, 'PATCH', `/api/statements/${id}/accept`, COMMERCIAL)).status).toBe(200);
});

test('refuse : OK si validé (→ 200)', async () => {
  const { app, id } = await seed('validated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, { comment: 'non' })).status).toBe(200);
});

test('refuse : refusé si pas validé (generated → 400)', async () => {
  const { app, id } = await seed('generated');
  expect((await req(app, 'PATCH', `/api/statements/${id}/refuse`, COMMERCIAL, { comment: 'non' })).status).toBe(400);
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

// Facture FIGÉE après acceptation : pas de re-upload sur un relevé `accepted` (sinon on
// pourrait remplacer la facture OCR-vérifiée / re-figer vatEligible → changer le montant payé).
test('facture : upload INTERDIT sur un relevé accepté → 400 (garde de statut)', async () => {
  const { app, id } = await seed('accepted', { invoicePath: 'inv.pdf' });
  const res = await req(app, 'POST', `/api/statements/${id}/invoice`, COMMERCIAL);
  expect(res.status).toBe(400);
  expect((await body<{ error: string }>(res)).error).toMatch(/validé/i);   // le garde de STATUT, pas "fichier manquant"
});
