// Outil PILOTE : purge manuelle d'un relevé + ses fees via une permission DÉDIÉE
// (fees.purge), quel que soit le statut, sans les droits manager ni l'ownership.
import { test, expect } from 'bun:test';
import { eq } from 'drizzle-orm';
import { commissionStatements, feeItems } from '../infrastructure/db/schema';
import { makeApp, req, body, MGR, CONTROLLER, COMMERCIAL, tok } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';
import type { StatementStatus } from '../domain/statement-status';

const PURGER = tok({ crmuser_id: 1, name: 'Purger', permissions: ['fees.purge'] });

async function seedWithFees(db: Db, status: StatementStatus = 'paying') {
  const [s] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'C', idAffiliate: 0, status, total: 100, invoicePath: 'inv.pdf' },
  ).returning();
  await db.insert(feeItems).values([
    { statementId: s.id, type: 'rule_commission', label: 'a', amount: 60, payable: true },
    { statementId: s.id, type: 'rule_commission', label: 'b', amount: 40, payable: true },
  ]);
  return s.id;
}

test('purge : fees.purge supprime le relevé + ses fees (même en paying) → 200', async () => {
  const { app, db } = makeApp();
  const id = await seedWithFees(db, 'paying');
  const res = await req(app, 'DELETE', `/api/statements/${id}/purge`, PURGER);
  expect(res.status).toBe(200);
  expect((await body<{ feesDeleted: number }>(res)).feesDeleted).toBe(2);
  expect((await db.select().from(commissionStatements).where(eq(commissionStatements.id, id))).length).toBe(0);
  expect((await db.select().from(feeItems).where(eq(feeItems.statementId, id))).length).toBe(0);
});

test('purge : 404 si le relevé n\'existe pas', async () => {
  const { app } = makeApp();
  expect((await req(app, 'DELETE', '/api/statements/99999/purge', PURGER)).status).toBe(404);
});

test('purge : refusée sans la permission fees.purge (manager, controller, commercial → 403)', async () => {
  const { app, db } = makeApp();
  const id = await seedWithFees(db);
  for (const who of [MGR, CONTROLLER, COMMERCIAL]) {
    expect((await req(app, 'DELETE', `/api/statements/${id}/purge`, who)).status).toBe(403);
  }
  // Le relevé est toujours là (aucune purge n'a eu lieu).
  expect((await db.select().from(commissionStatements).where(eq(commissionStatements.id, id))).length).toBe(1);
});
