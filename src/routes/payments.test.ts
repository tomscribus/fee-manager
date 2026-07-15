// Chemin argent — état intermédiaire `paying` (anti double-virement), mark-paid
// (paying → paid, atomique, facture requise, périmètre, réservé DAF), revert.
import { test, expect } from 'bun:test';
import { eq } from 'drizzle-orm';
import { commissionStatements, feeItems } from '../infrastructure/db/schema';
import { makeApp, req, body, DAF, tok, fakeCrm } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';
import type { CrmClient } from '../infrastructure/crm-client';

type Mark    = { ok: boolean; paid: number; skipped: number[]; crmError?: boolean };
type Revert  = { ok: boolean; reverted: number; skipped: number[] };
type Pending = { toExport: { id: number }[]; sending: { id: number; sepa_batch_id: string }[] };

// Relevé `paying` (prêt à confirmer payé) : facture + lot SEPA. Statut/champs surchargeables.
async function seedPaying(db: Db, extra: Record<string, unknown> = {}): Promise<number> {
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status: 'paying', total: 100,
      invoicePath: 'inv.pdf', sepaBatchId: 'B1', sepaAt: '2026-06-01T00:00:00Z', ...extra },
  ).returning();
  return s.id;
}
async function seedPayingWithProject(db: Db, projectId: number): Promise<number> {
  const id = await seedPaying(db);
  await db.insert(feeItems).values(
    { statementId: id, type: 'rule_commission', label: 'l', amount: 100, dealProjectId: projectId, payable: true },
  );
  return id;
}

test('mark-paid : paying + facture → payé', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db);
  const res = await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] });
  expect(res.status).toBe(200);
  const b = await body<Mark>(res);
  expect(b.paid).toBe(1);
  expect(b.skipped).toEqual([]);
});

test('mark-paid : pose fee_status CRM sur les projets AVANT de payer', async () => {
  const posted: { path: string; body: unknown }[] = [];
  const crm = { ...fakeCrm, post: async (path: string, b: unknown) => { posted.push({ path, body: b }); return {}; } } as unknown as CrmClient;
  const { app, db } = makeApp({ crm });
  const id = await seedPayingWithProject(db, 777);
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(1);
  expect(posted).toEqual([{ path: '/projects/fee-status', body: { ids: [777] } }]);
});

test('mark-paid : échec CRM → 502, relevé NON payé (reste paying, re-cliquable)', async () => {
  const crm = { ...fakeCrm, post: async () => { throw new Error('CRM down'); } } as unknown as CrmClient;
  const { app, db } = makeApp({ crm });
  const id  = await seedPayingWithProject(db, 777);
  const res = await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] });
  expect(res.status).toBe(502);
  const b = await body<Mark>(res);
  expect(b.crmError).toBe(true);
  expect(b.paid).toBe(0);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('paying');
});

test('mark-paid : relevé encore accepted (pas exporté) → ignoré (skipped)', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db, { status: 'accepted', sepaBatchId: null, sepaAt: null });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(0);            // paiement UNIQUEMENT depuis paying (après export SEPA)
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : double appel → UN SEUL paiement (transition atomique)', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db);
  await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(0);
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : sans facture → ignoré (skipped)', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db, { invoicePath: null });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(0);
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : hors périmètre → ignoré', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db, { idAffiliate: 0 });
  const payerAff = tok({ crmuser_id: 1, role: 'admin', scope: 'affiliate', roles: ['DAF'], canPay: true });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', payerAff, { statementIds: [id] }));
  expect(b.paid).toBe(0);
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : réservé au DAF (admin non-DAF → 403)', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db);
  const admin = tok({ crmuser_id: 1, role: 'admin', scope: 'all', roles: ['admin'] });
  expect((await req(app, 'POST', '/api/payments/mark-paid', admin, { statementIds: [id] })).status).toBe(403);
});

test('revert : paying → approved (efface le lot) — banque a rejeté', async () => {
  const { app, db } = makeApp();
  const id = await seedPaying(db);
  const b = await body<Revert>(await req(app, 'POST', '/api/payments/revert', DAF, { statementIds: [id] }));
  expect(b.reverted).toBe(1);
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('approved');   // re-export depuis 'approved' (validé DAF + facture)
  expect(row.sepaBatchId).toBeNull();
});

test('pending : approved → toExport, paying → sending (total <= 0 exclu)', async () => {
  const { app, db } = makeApp();
  const acc  = await seedPaying(db, { status: 'approved', sepaBatchId: null, sepaAt: null, total: 100 });
  const neg  = await seedPaying(db, { status: 'approved', sepaBatchId: null, sepaAt: null, total: -50 });
  const pay  = await seedPaying(db, { total: 100 });
  const b = await body<Pending>(await req(app, 'GET', '/api/payments/pending', DAF));
  const toExport = b.toExport.map(r => r.id);
  const sending  = b.sending.map(r => r.id);
  expect(toExport).toContain(acc);
  expect(toExport).not.toContain(neg);      // montant ≤ 0 exclu
  expect(sending).toContain(pay);
  expect(sending).not.toContain(acc);
});
