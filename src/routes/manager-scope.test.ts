// Périmètre du rôle `manager` : n'agit QUE sur ses crmusers gérés (managedCrmusers,
// scope 'managed'). MGR gère le crmuser 42 (cf. harness).
import { test, expect } from 'bun:test';
import { commissionStatements } from '../infrastructure/db/schema';
import type { Db } from '../infrastructure/db/client';
import { makeApp, req, body, MGR, ADMIN } from '../test-helpers/harness';

async function seedFor(db: Db, commercialId: number, idAffiliate = 0): Promise<number> {
  const [s] = await db.insert(commissionStatements).values(
    { commercialId, commercialName: 'C', idAffiliate, status: 'validated', total: 100 },
  ).returning();
  return s.id;
}

test('manager : la liste ne montre QUE ses crmusers gérés', async () => {
  const { app, db } = makeApp();
  const mine  = await seedFor(db, 42);
  const other = await seedFor(db, 99);
  const ids = (await body<{ id: number }[]>(await req(app, 'GET', '/api/statements', MGR))).map(r => r.id);
  expect(ids).toContain(mine);
  expect(ids).not.toContain(other);
});

test('manager : accès à un relevé géré → 200', async () => {
  const { app, db } = makeApp();
  const mine = await seedFor(db, 42);
  expect((await req(app, 'GET', `/api/statements/${mine}`, MGR)).status).toBe(200);
});

test('manager : accès à un relevé HORS périmètre → 403', async () => {
  const { app, db } = makeApp();
  const other = await seedFor(db, 99);
  expect((await req(app, 'GET', `/api/statements/${other}`, MGR)).status).toBe(403);
});

test('manager : génération HORS périmètre → 403', async () => {
  const { app } = makeApp();
  expect((await req(app, 'POST', '/api/statements/generate', MGR, { crmuser_id: 99, name: 'X' })).status).toBe(403);
});

test('manager : génération dans son périmètre → autorisée (pas 403)', async () => {
  const { app } = makeApp();
  // feed vide (fakeCrm) → 200 null, mais l'autorisation passe (≠ 403).
  expect((await req(app, 'POST', '/api/statements/generate', MGR, { crmuser_id: 42, name: 'X' })).status).not.toBe(403);
});

test('admin : voit tous les relevés (contrôle)', async () => {
  const { app, db } = makeApp();
  await seedFor(db, 42); await seedFor(db, 99);
  expect((await body<{ id: number }[]>(await req(app, 'GET', '/api/statements', ADMIN))).length).toBe(2);
});
