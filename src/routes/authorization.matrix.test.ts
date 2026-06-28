// Matrice d'AUTORISATION des routes — fige le comportement ACTUEL (rôle × route)
// AVANT le refactor des gardes. Tout ce qui touche « qui a le droit » doit rester
// vert pendant l'unification des gardes / loadStatement.
//
// Note : pour les POST gardés, on envoie un body VALIDE → la garde (403) se déclenche
// indépendamment de la validation. On capture l'autorisation, pas l'ordre validation.
import { test, expect, beforeEach } from 'bun:test';
import { commissionStatements } from '../infrastructure/db/schema';
import { makeApp, req, body, ADMIN, DAF, MGR_AFF, MGR_INT, COMMERCIAL, tok } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';

const OTHER_COMMERCIAL = tok({ crmuser_id: 77, name: 'Autre', role: 'commercial', scope: 'all', roles: [] });

// App + 2 relevés seedés. S1 : interne (id_affiliate 0), propriété du commercial 42,
// validé. S2 : affilié (id_affiliate 5), commercial 99, généré.
async function setup() {
  const { app, db } = makeApp();
  const seed = db as Db;
  const [s1] = await seed.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'Commercial', idAffiliate: 0, status: 'validated', total: 100 },
  ).returning();
  const [s2] = await seed.insert(commissionStatements).values(
    { commercialId: 99, commercialName: 'Affilié', idAffiliate: 5, status: 'generated', total: 200 },
  ).returning();
  return { app, db: seed, s1Id: s1.id, s2Id: s2.id };
}

// ── Routes ADMIN-only : commercial → 403 ────────────────────────────────────
test('admin-only : commercial rejeté (403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'POST', '/api/statements/generate', COMMERCIAL, { crmuser_id: 1, name: 'x' })).status).toBe(403);
  expect((await req(app, 'GET',  '/api/statements/candidates', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'POST', '/api/statements/generate-all', COMMERCIAL, { people: [{ crmuser_id: 1, name: 'x' }] })).status).toBe(403);
  expect((await req(app, 'GET',  '/api/commissions', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/rules', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/rule-sets', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/data-sources', COMMERCIAL)).status).toBe(403);
  expect((await req(app, 'GET',  '/api/commerciaux', COMMERCIAL)).status).toBe(403);   // H1 : annuaire CRM gardé
});

// SoD paiement (H3) : seul le DAF marque payé (via /payments/mark-paid). L'admin ne
// peut PAS poser 'paid' via /status (retiré de ADMIN_SETTABLE → rejet de validation).
test('SoD : admin ne peut pas marquer payé via /status', async () => {
  const { app, s1Id } = await setup();   // s1 = accepted ? non, validated — peu importe, 'paid' est rejeté en amont
  expect((await req(app, 'PATCH', `/api/statements/${s1Id}/status`, ADMIN, { status: 'paid' })).status).toBe(400);
});

// SoD paiement : marquer payé ET générer le SEPA sont RÉSERVÉS au DAF (canPay). Ni les
// managers (affilié/interne) ni un admin NON-DAF ne doivent pouvoir déclencher un paiement.
test('paiement DAF-only : managers et admin non-DAF rejetés (403)', async () => {
  const { app } = await setup();
  for (const who of [MGR_AFF, MGR_INT, ADMIN]) {
    expect((await req(app, 'POST', '/api/payments/mark-paid', who, { statementIds: [1] })).status).toBe(403);
    expect((await req(app, 'POST', '/api/payments/sepa',      who, { statementIds: [1] })).status).toBe(403);
  }
  // le DAF, lui, passe la garde (pas 403).
  expect((await req(app, 'POST', '/api/payments/mark-paid', DAF, { statementIds: [1] })).status).not.toBe(403);
});

// Périmètre (H2) : l'aperçu live par crmuser_id arbitraire est réservé au scope global.
test('commissions/live : manager scopé rejeté (403), global OK', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=42', MGR_AFF)).status).toBe(403);
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=42', MGR_INT)).status).toBe(403);
  expect((await req(app, 'GET', '/api/commissions/live?crmuser_id=42', ADMIN)).status).not.toBe(403);
});

test('admin-only : admin accepté (pas 403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/commissions', ADMIN)).status).toBe(200);
  expect((await req(app, 'GET', '/api/rules', ADMIN)).status).toBe(200);
  expect((await req(app, 'GET', '/api/data-sources', ADMIN)).status).toBe(200);
});

// ── Routes COMMERCIAL-only : admin → 403 ────────────────────────────────────
test('commercial-only : admin rejeté (403)', async () => {
  const { app, s1Id } = await setup();
  expect((await req(app, 'GET',  '/api/statements/current', ADMIN)).status).toBe(403);
  expect((await req(app, 'POST', `/api/statements/${s1Id}/invoice`, ADMIN)).status).toBe(403);
});

test('commercial-only : commercial accepté (pas 403)', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/statements/current', COMMERCIAL)).status).toBe(200);
});

// ── Route partagée GET /:id : propriétaire OU admin-dans-le-périmètre ────────
test('GET /:id : propriétaire OK, autre commercial 403, admin OK', async () => {
  const { app, s1Id } = await setup();
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, COMMERCIAL)).status).toBe(200);       // propriétaire (42)
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, OTHER_COMMERCIAL)).status).toBe(403);  // autre commercial
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, ADMIN)).status).toBe(200);            // admin
});

// ── Périmètre manager (scope) sur GET /:id et la liste ──────────────────────
test('scope manager : interne voit interne, affilié voit affilié', async () => {
  const { app, s1Id, s2Id } = await setup();
  // S1 interne, S2 affilié
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, MGR_INT)).status).toBe(200);  // interne ✓
  expect((await req(app, 'GET', `/api/statements/${s1Id}`, MGR_AFF)).status).toBe(403);  // interne hors périmètre affilié
  expect((await req(app, 'GET', `/api/statements/${s2Id}`, MGR_AFF)).status).toBe(200);  // affilié ✓
  expect((await req(app, 'GET', `/api/statements/${s2Id}`, MGR_INT)).status).toBe(403);  // affilié hors périmètre interne
});

test('scope manager : la LISTE est filtrée par périmètre', async () => {
  const { app, s1Id, s2Id } = await setup();
  const intList = await body<{ id: number }[]>(await req(app, 'GET', '/api/statements', MGR_INT));
  const affList = await body<{ id: number }[]>(await req(app, 'GET', '/api/statements', MGR_AFF));
  expect(intList.map(s => s.id)).toEqual([s1Id]);   // interne uniquement
  expect(affList.map(s => s.id)).toEqual([s2Id]);   // affilié uniquement
});

// ── Paiements : réservé au DAF (canPay) ─────────────────────────────────────
test('paiements : admin non-DAF rejeté, DAF accepté', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/payments/pending', ADMIN)).status).toBe(403);
  expect((await req(app, 'GET', '/api/payments/pending', DAF)).status).toBe(200);
});

// ── Non authentifié ─────────────────────────────────────────────────────────
test('sans token → 401 partout', async () => {
  const { app } = await setup();
  expect((await req(app, 'GET', '/api/statements')).status).toBe(401);
  expect((await req(app, 'GET', '/api/commissions')).status).toBe(401);
});

// ── Couverture EXHAUSTIVE des gardes de rôle de statements.ts ────────────────
// (body valides → la garde 403 prime sur la validation ; fige l'intention avant refacto)
test('statements admin-only : commercial → 403 (toutes les routes)', async () => {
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

test('statements commercial-only : admin → 403 (toutes les routes)', async () => {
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

// POST /:id/fee-items applique le périmètre (loadStatement) ET l'éditabilité.
test('fee-items : périmètre manager appliqué', async () => {
  const { app, db, s1Id } = await setup();   // s1 = interne VALIDÉ (non éditable)
  // Relevé interne ÉDITABLE (generated) pour tester le périmètre indépendamment de l'éditabilité.
  const [s3] = await db.insert(commissionStatements).values(
    { commercialId: 42, commercialName: 'Commercial', idAffiliate: 0, status: 'generated', total: 0 },
  ).returning();
  expect((await req(app, 'POST', `/api/statements/${s3.id}/fee-items`, MGR_INT, { label: 'x', amount: 1 })).status).toBe(201);  // interne + éditable : OK
  expect((await req(app, 'POST', `/api/statements/${s3.id}/fee-items`, MGR_AFF, { label: 'x', amount: 1 })).status).toBe(403);  // affilié : hors périmètre
  // Garde éditabilité : on ne peut PAS ajouter une ligne à un relevé validé (intégrité du montant après lock).
  expect((await req(app, 'POST', `/api/statements/${s1Id}/fee-items`, MGR_INT, { label: 'x', amount: 1 })).status).toBe(400);
});
