// Chemin argent — mark-paid : atomicité (anti double-paiement), facture requise,
// périmètre, réservé au DAF, et reporting des ids ignorés.
import { test, expect } from 'bun:test';
import { eq } from 'drizzle-orm';
import { commissionStatements, feeItems } from '../infrastructure/db/schema';
import { makeApp, req, body, DAF, tok, fakeCrm } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';
import type { CrmClient } from '../infrastructure/crm-client';

type Mark = { ok: boolean; paid: number; skipped: number[]; crmError?: boolean };

async function seedAccepted(db: Db, extra: Record<string, unknown> = {}): Promise<number> {
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status: 'accepted', total: 100, invoicePath: 'inv.pdf', ...extra },
  ).returning();
  return s.id;
}

// Relevé accepté AVEC une ligne payable rattachée à un projet (pour exercer le flag CRM).
async function seedAcceptedWithProject(db: Db, projectId: number): Promise<number> {
  const id = await seedAccepted(db);
  await db.insert(feeItems).values(
    { statementId: id, type: 'rule_commission', label: 'l', amount: 100, dealProjectId: projectId, payable: true },
  );
  return id;
}

test('mark-paid : accepté + facture → payé', async () => {
  const { app, db } = makeApp();
  const id = await seedAccepted(db);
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
  const id = await seedAcceptedWithProject(db, 777);
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(1);
  expect(posted).toEqual([{ path: '/projects/fee-status', body: { ids: [777] } }]);
});

test('mark-paid : échec CRM → 502, relevé NON payé (reste accepted, re-cliquable)', async () => {
  const crm = { ...fakeCrm, post: async () => { throw new Error('CRM down'); } } as unknown as CrmClient;
  const { app, db } = makeApp({ crm });
  const id  = await seedAcceptedWithProject(db, 777);
  const res = await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] });
  expect(res.status).toBe(502);
  const b = await body<Mark>(res);
  expect(b.crmError).toBe(true);
  expect(b.paid).toBe(0);
  // Le relevé reste `accepted` → re-cliquer « Payer » le retentera.
  const [row] = await db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
  expect(row.status).toBe('accepted');
});

test('SEPA : un relevé à total <= 0 est exclu de la liste à payer (jamais de montant négatif dans le lot)', async () => {
  const { app, db } = makeApp();
  const ok   = await seedAccepted(db, { total: 100 });
  const neg  = await seedAccepted(db, { total: -50 });
  const zero = await seedAccepted(db, { total: 0 });
  const b = await body<{ data: { id: number }[] }>(await req(app, 'GET', '/api/payments/pending', DAF));
  const ids = b.data.map(r => r.id);
  expect(ids).toContain(ok);
  expect(ids).not.toContain(neg);
  expect(ids).not.toContain(zero);
});

test('mark-paid : double appel → UN SEUL paiement (transition atomique)', async () => {
  const { app, db } = makeApp();
  const id = await seedAccepted(db);
  await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] });           // 1er → payé
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));  // 2e
  expect(b.paid).toBe(0);
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : sans facture → ignoré (skipped)', async () => {
  const { app, db } = makeApp();
  const id = await seedAccepted(db, { invoicePath: null });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [id] }));
  expect(b.paid).toBe(0);
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : hors périmètre → ignoré', async () => {
  const { app, db } = makeApp();
  const id = await seedAccepted(db, { idAffiliate: 0 });   // interne
  const payerAff = tok({ crmuser_id: 1, role: 'admin', scope: 'affiliate', roles: ['DAF'], canPay: true });
  const b = await body<Mark>(await req(app, 'POST', '/api/payments/mark-paid', payerAff, { statementIds: [id] }));
  expect(b.paid).toBe(0);          // interne, hors du périmètre affilié du payeur
  expect(b.skipped).toEqual([id]);
});

test('mark-paid : réservé au DAF (admin non-DAF → 403)', async () => {
  const { app, db } = makeApp();
  const id = await seedAccepted(db);
  const admin = tok({ crmuser_id: 1, role: 'admin', scope: 'all', roles: ['admin'] });
  expect((await req(app, 'POST', '/api/payments/mark-paid', admin, { statementIds: [id] })).status).toBe(403);
});
