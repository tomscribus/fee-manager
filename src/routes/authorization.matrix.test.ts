// Matrice d'AUTORISATION des routes — modèle PERMISSION-based.
//   ADMIN = ['*'] (super) · DAF = statements.manage+control+payments+audit ·
//   MGR = statements.manage + ownership [42] · COMMERCIAL = crmuser 42, aucune perm.
// Deux axes : PERMISSION (action, via requirePermission) + OWNERSHIP (canManage, CRM).
import { test, expect } from 'bun:test';
import { commissionStatements } from '../infrastructure/db/schema';
import { makeApp, req, body, ADMIN, DAF, MGR, COMMERCIAL, tok } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';

const OTHER_COMMERCIAL = tok({ crmuser_id: 77, name: 'Autre', permissions: [] });

// App + 2 relevés. S1 : crmuser 42 (géré par MGR), validé. S2 : crmuser 99 (NON géré), généré.
async function setup() {
  const { app, db } = makeApp();
  const seed = db as Db;
  const [s1] = await seed.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'Commercial', idAffiliate: 0, status: 'validated', total: 100 },
  ).returning();
  const [s2] = await seed.insert(commissionStatements).values(
    { commercialId: 99, commercialName: 'Autre', idAffiliate: 5, status: 'generated', total: 200 },
  ).returning();
  return { app, db: seed, s1Id: s1.id, s2Id: s2.id };
}

// ── Routes back-office : un payé (sans perm) → 403 ──────────────────────────
test('back-office : commercial (aucune perm) rejeté (403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'POST', '/api/statements/generate', COMMERCIAL, { crmuser_id: 1, name: 'x' })).status).toBe(403);
  expect((await req(app, 'GET',  '/api/statements/candidates', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'POST', '/api/statements/generate-all', COMMERCIAL, { people: [{ crmuser_id: 1, name: 'x' }] })).status).toBe(403);
  expect((await req(app, 'GET',  '/api/commissions', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/rules', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/rule-sets', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/data-sources', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/commerciaux', COMMERCIAL)).status).toBe(403);
});

// SoD : personne ne pose 'paid' via /status (retiré de ADMIN_SETTABLE), même un super-admin.
test('SoD : admin ne peut pas marquer payé via /status', async () => {
  const { app, s1Id } = await setup();
  expect((await req(app, 'PATCH', `/api/statements/${s1Id}/status`, ADMIN, { status: 'paid' })).status).toBe(400);
});

// Paiements = permission fees.payments. Un back-office SANS cette perm (manager) → 403.
test('paiements : sans fees.payments → 403 ; DAF → OK', async () => {
  const { app } = await setup();
  expect((await req(app, 'POST', '/api/payments/mark-paid', MGR, { statementIds: [1] })).status).toBe(403);
  expect((await req(app, 'POST', '/api/payments/sepa',      MGR, { statementIds: [1] })).status).toBe(403);
  expect((await req(app, 'GET',  '/api/payments/pending',   MGR)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/payments/pending',   DAF)).status).toBe(200);
  expect((await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [1] })).status).not.toBe(403);
});

// commissions/live : le manager y accède pour SES crmusers gérés (ownership), pas les autres.
test('commissions/live : manager OK pour ses crmusers, 403 hors périmètre', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=42', MGR)).status).not.toBe(403);   // géré
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=77', MGR)).status).toBe(403);       // non géré
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=42', ADMIN)).status).not.toBe(403); // super-admin
});

test('back-office : admin (*) accepté (pas 403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/commissions', ADMIN)).status).toBe(200);
  expect((await req(app, 'GET', '/api/rules', ADMIN)).status).toBe(200);
  expect((await req(app, 'GET', '/api/data-sources', ADMIN)).status).toBe(200);
});

// ── Routes de l'espace payé : un back-office → 403 ──────────────────────────
test('espace payé : back-office rejeté (403)', async () => {
  const { app, s1Id } = await setup();
  expect((await req(app, 'GET',  '/api/statements/current', ADMIN)).status).toBe(403);
  expect((await req(app, 'POST', `/api/statements/${s1Id}/invoice`, ADMIN)).status).toBe(403);
});

test('espace payé : commercial accepté (pas 403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/statements/current', COMMERCIAL)).status).toBe(200);
});

// ── GET /:id : propriétaire OU back-office-dans-l'ownership ──────────────────
test('GET /:id : propriétaire OK, autre commercial 403, admin OK', async () => {
  const { app, s1Id } = await setup();
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, COMMERCIAL)).status).toBe(200);
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, OTHER_COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, ADMIN)).status).toBe(200);
});

// ── Ownership manager : SES crmusers gérés uniquement ───────────────────────
test('ownership manager : voit ses crmusers gérés, pas les autres', async () => {
  const { app, s1Id, s2Id } = await setup();
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, MGR)).status).toBe(200);  // crmuser 42 géré ✓
  expect((await req(app, 'GET', `/api/statements/${s2Id}`, MGR)).status).toBe(403);  // crmuser 99 non géré
});

test('ownership manager : la LISTE est filtrée', async () => {
  const { app, s1Id } = await setup();
  const list = await body<{ id: number }[]>(await req(app, 'GET', '/api/statements', MGR));
  expect(list.map(s => s.id)).toEqual([s1Id]);   // uniquement crmuser 42
});

// ── Non authentifié ─────────────────────────────────────────────────────────
test('sans token → 401 partout', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/statements')).status).toBe(401);
  expect((await req(app, 'GET', '/api/commissions')).status).toBe(401);
});

// ── Couverture des gardes back-office de statements.ts ──────────────────────
test('statements back-office : commercial → 403 (toutes les routes)', async () => {
  const { app, s1Id } = await setup();
  const routes: [string, string, unknown?][] = [
    ['POST',   '/api/statements/generate', { crmuser_id: 1, name: 'x' }],
    ['GET',    '/api/statements/candidates'],
    ['POST',   '/api/statements/generate-all', { people: [{ crmuser_id: 1, name: 'x' }] }],
    ['DELETE', `/api/statements/${s1Id}`],
    ['PATCH',  `/api/statements/${s1Id}/status`, { status: 'validated' }],
    ['POST',   `/api/statements/${s1Id}/fee-items`, { label: 'x', amount: 1 }],
    ['PATCH',  `/api/statements/${s1Id}/fee-items/1`, { amount: 1, comment: 'x' }],
    ['PATCH',  `/api/statements/${s1Id}/fee-items/1/reviewed`, { reviewed: true }],
  ];
  for (const [m, p, b] of routes) expect((await req(app, m, p, COMMERCIAL, b)).status).toBe(403);
});

test('statements espace payé : back-office → 403 (toutes les routes)', async () => {
  const { app, s1Id } = await setup();
  const routes: [string, string, unknown?][] = [
    ['GET',   '/api/statements/current'],
    ['GET',   '/api/statements/current/enrich'],
    ['GET',   '/api/statements/current/estimate-items'],
    ['PATCH', `/api/statements/${s1Id}/accept`],
    ['PATCH', `/api/statements/${s1Id}/refuse`, { comment: 'x' }],
    ['POST',  `/api/statements/${s1Id}/invoice`],
  ];
  for (const [m, p, b] of routes) expect((await req(app, m, p, ADMIN, b)).status).toBe(403);
});

// POST /:id/fee-items applique l'ownership (loadStatement) ET l'éditabilité.
test('fee-items : ownership manager appliqué', async () => {
  const { app, db, s1Id } = await setup();   // s1 = crmuser 42 VALIDÉ (non éditable)
  const [s3] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'Commercial', idAffiliate: 0, status: 'generated', total: 0 },
  ).returning();
  const [s4] = await db.insert(commissionStatements).values(
    { commercialId: 88, commercialName: 'NonGéré', idAffiliate: 5, status: 'generated', total: 0 },
  ).returning();
  expect((await req(app, 'POST', `/api/statements/${s3.id}/fee-items`, MGR, { label: 'x', amount: 1 })).status).toBe(201);  // 42 géré + éditable
  expect((await req(app, 'POST', `/api/statements/${s4.id}/fee-items`, MGR, { label: 'x', amount: 1 })).status).toBe(403);  // 99 non géré
  expect((await req(app, 'POST', `/api/statements/${s1Id}/fee-items`, MGR, { label: 'x', amount: 1 })).status).toBe(400);  // 42 géré mais validé (non éditable)
});
