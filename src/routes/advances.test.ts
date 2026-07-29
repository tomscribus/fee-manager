// Portefeuille d'avances (grand-livre) : solde = somme des mouvements, prélèvement au paiement
// (plafonné par le solde ET par le virement), relâche du prélèvement si le virement est annulé.
import { test, expect } from 'bun:test';
import { commissionStatements, billingInfo } from '../infrastructure/db/schema';
import { makeApp, req, body, DAF, COMMERCIAL } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';

type Adv     = { id: number; crmuser_id: number; amount: number; statement_id: number | null };
type List    = { balances: { crmuser_id: number; balance: number }[]; entries: Adv[] };
type One     = { crmuser_id: number; balance: number; entries: Adv[] };
type Pending = {
  toExport: { id: number; amount: number; advance_balance: number }[];
  sending:  { id: number; advance_deducted: number }[];
};

// Compte débiteur entreprise : sans lui l'export SEPA renvoie 503.
const COMPANY = { name: 'Groupe Verlaine', iban: 'FR7630004000031234567890143', bic: 'BNPAFRPP' };

const newAdvance = (crmuserId: number, amount: number, label = 'Avance') =>
  ({ crmuser_id: crmuserId, commercial_name: 'C', label, amount });

// Relevé APPROUVÉ, exportable : facture déposée + validée, IBAN présent.
async function seedExportable(db: Db, crmuserId: number, total: number): Promise<number> {
  const [s] = await db.insert(commissionStatements).values({
    commercialId: crmuserId, commercialName: 'C', idAffiliate: 0, status: 'approved',
    total, vatEligible: false,            // pas de TVA → montant viré = total (simplifie l'assertion)
    invoicePath: 'inv.pdf', invoiceReviewedAt: '2026-09-01T00:00:00Z',
  }).returning();
  await db.insert(billingInfo).values({
    crmuserId, idAffiliate: 0, vatEligible: false,
    iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP', billingName: 'C',
  }).onConflictDoNothing();
  return s.id;
}

test('solde = somme des mouvements (crédits − prélèvements)', async () => {
  const { app } = makeApp();
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 1500));
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, -200, 'Correction'));
  const b = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  expect(b.balance).toBe(1300);
  expect(b.entries).toHaveLength(2);
});

test('un solde nul n\'apparaît plus dans les soldes (rien à récupérer)', async () => {
  const { app } = makeApp();
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 500));
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, -500, 'Correction'));
  const b = await body<List>(await req(app, 'GET', '/api/advances', DAF));
  expect(b.balances.find(x => x.crmuser_id === 42)).toBeUndefined();
});

test('réservé au DAF : un commercial ne voit pas le portefeuille', async () => {
  const { app } = makeApp();
  expect((await req(app, 'GET', '/api/advances', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'POST', '/api/advances', COMMERCIAL, newAdvance(42, 100))).status).toBe(403);
});

test('le solde d\'avance est exposé sur la ligne à exporter', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  await seedExportable(db, 42, 900);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 1500));
  const b = await body<Pending>(await req(app, 'GET', '/api/payments/pending', DAF));
  expect(b.toExport[0].advance_balance).toBe(1500);
});

test('export SEPA : le prélèvement réduit le virement ET le solde', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 900);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 1500));

  const res = await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 400 }],
  });
  expect(res.status).toBe(200);
  const xml = await res.text();
  expect(xml).toContain('<InstdAmt Ccy="EUR">500.00</InstdAmt>');   // 900 − 400

  const b = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  expect(b.balance).toBe(1100);                                     // 1500 − 400
  expect(b.entries[0].statement_id).toBe(id);                       // prélèvement tracé
});

test('le prélèvement est plafonné par le montant du virement (jamais de négatif)', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 300);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 5000));
  // Demande 1000 alors que le virement n'est que de 300 → on ne prélève que 300.
  const res = await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 1000 }],
  });
  expect(res.status).toBe(200);
  const b = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  expect(b.balance).toBe(4700);                                     // 5000 − 300 (pas −1000)
});

test('le prélèvement est plafonné par le solde disponible', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 900);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 100));
  const res = await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 400 }],
  });
  const xml = await res.text();
  expect(xml).toContain('<InstdAmt Ccy="EUR">800.00</InstdAmt>');   // 900 − 100 (solde dispo)
  const b = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  expect(b.balance).toBe(0);
});

test('paiement intégralement absorbé : aucun virement émis, mais le relevé part en paiement', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 500);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 500));
  const res = await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 500 }],
  });
  expect(res.status).toBe(200);
  const b = await body<{ noTransfer: boolean; absorbed: number }>(res);
  expect(b.noTransfer).toBe(true);
  expect(b.absorbed).toBe(1);
});

test('virement annulé (revert) : le prélèvement est relâché, le solde remonte', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 900);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 1500));
  await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 400 }],
  });
  expect((await body<One>(await req(app, 'GET', '/api/advances/42', DAF))).balance).toBe(1100);

  await req(app, 'POST', '/api/payments/revert', DAF, { statementIds: [id] });
  const after = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  expect(after.balance).toBe(1500);                                 // avance NON consommée
  expect(after.entries.every(e => e.statement_id == null)).toBe(true);
});

test('un prélèvement lié à un paiement n\'est pas supprimable à la main', async () => {
  const { app, db } = makeApp({ company: COMPANY });
  const id = await seedExportable(db, 42, 900);
  await req(app, 'POST', '/api/advances', DAF, newAdvance(42, 1500));
  await req(app, 'POST', '/api/payments/sepa', DAF, {
    statementIds: [id], deductions: [{ statementId: id, amount: 400 }],
  });
  const list = await body<One>(await req(app, 'GET', '/api/advances/42', DAF));
  const deduction = list.entries.find(e => e.statement_id != null)!;
  expect((await req(app, 'DELETE', `/api/advances/${deduction.id}`, DAF)).status).toBe(409);
});
