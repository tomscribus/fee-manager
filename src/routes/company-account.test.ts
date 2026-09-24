// Comptes débiteurs de l'entreprise (DEUX entités : interne / affiliés), configurables depuis
// l'écran Paiements, l'entité étant CHOISIE par le DAF à l'export.
// Champ SENSIBLE (le modifier redirige les virements) → verrouillé par test : permission,
// validation mod-97, IBAN jamais relu en clair, priorité base > secrets, et fidélité du
// re-téléchargement (même débiteur que le fichier d'origine).
import { test, expect } from 'bun:test';
import { commissionStatements, billingInfo } from '../infrastructure/db/schema';
import { makeApp, req, body, DAF, COMMERCIAL, MGR } from '../test-helpers/harness';
import type { Db } from '../infrastructure/db/client';

// Compte injecté par les secrets Cloudflare (le REPLI, commun aux deux entités).
const SECRET  = { name: 'Verlaine SECRET',  iban: 'FR7630004000031234567890143', bic: 'BNPAFRPP' };
const INTERNE = { name: 'Verlaine Interne', iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' };
const AFFILIE = { name: 'Verlaine Affilie', iban: 'FR1420041010050500013M02606', bic: 'PSSTFRPP' };

type Entity = {
  key: 'internal' | 'affiliate';
  name: string | null; configured: boolean; iban_last4: string | null;
  bic: string | null; source: 'db' | 'secret'; updated_by: string | null;
};
type Pending = { companies: Entity[] };

const entity = (b: Pending, key: string) => b.companies.find(e => e.key === key)!;

// IBAN du DÉBITEUR dans le pain.001 (≠ IBAN des bénéficiaires, qui apparaissent aussi).
const debtorIban = (xml: string) => xml.match(/<DbtrAcct><Id><IBAN>([^<]+)<\/IBAN>/)?.[1] ?? null;

async function seedExportable(db: Db, crmuserId: number, total: number): Promise<number> {
  const [s] = await db.insert(commissionStatements).values({
    commercialId: crmuserId, commercialName: 'C', idAffiliate: 0, status: 'approved',
    total, vatEligible: false,
    invoicePath: 'inv.pdf', invoiceReviewedAt: '2026-09-01T00:00:00Z',
  }).returning();
  await db.insert(billingInfo).values({
    crmuserId, idAffiliate: 0, vatEligible: false,
    iban: 'FR7630007000011234567890185', bic: 'SOGEFRPP', billingName: 'C',   // distinct des 2 entités
  }).onConflictDoNothing();
  return s.id;
}

test('les DEUX entités sont exposées ; sans rien en base elles viennent des secrets', async () => {
  const { app } = makeApp({ company: SECRET });
  const b = await body<Pending>(await req(app, 'GET', '/api/payments/pending', DAF));
  expect(b.companies.map(e => e.key)).toEqual(['internal', 'affiliate']);
  for (const e of b.companies) {
    expect(e.source).toBe('secret');
    expect(e.configured).toBe(true);        // repli disponible
  }
});

test('chaque entité se configure indépendamment', async () => {
  const { app } = makeApp({ company: SECRET });
  expect((await req(app, 'PUT', '/api/payments/company/internal',  DAF, INTERNE)).status).toBe(200);
  const b = await body<Pending>(await req(app, 'GET', '/api/payments/pending', DAF));
  expect(entity(b, 'internal').source).toBe('db');
  expect(entity(b, 'internal').name).toBe('Verlaine Interne');
  expect(entity(b, 'affiliate').source).toBe('secret');   // l'autre reste au repli
});

test('entité inconnue → 400', async () => {
  const { app } = makeApp({ company: SECRET });
  expect((await req(app, 'PUT', '/api/payments/company/autre', DAF, INTERNE)).status).toBe(400);
});

test('l\'IBAN n\'est JAMAIS renvoyé en clair (4 derniers chiffres seulement)', async () => {
  const { app } = makeApp({ company: SECRET });
  await req(app, 'PUT', '/api/payments/company/internal', DAF, INTERNE);
  const raw = await (await req(app, 'GET', '/api/payments/pending', DAF)).text();
  expect(raw).not.toContain(INTERNE.iban);
  expect(entity(JSON.parse(raw), 'internal').iban_last4).toBe('0189');
});

test('IBAN invalide (clé mod-97 fausse) → 400, rien n\'est écrit', async () => {
  const { app } = makeApp({ company: SECRET });
  const bad = { ...INTERNE, iban: 'FR7630006000011234567890188' };
  expect((await req(app, 'PUT', '/api/payments/company/internal', DAF, bad)).status).toBe(400);
  const b = await body<Pending>(await req(app, 'GET', '/api/payments/pending', DAF));
  expect(entity(b, 'internal').source).toBe('secret');
});

test('BIC invalide → 400', async () => {
  const { app } = makeApp({ company: SECRET });
  expect((await req(app, 'PUT', '/api/payments/company/internal', DAF, { ...INTERNE, bic: 'TROPCOURT' })).status).toBe(400);
});

test('réservé à fees.payments : commercial et manager refusés', async () => {
  const { app } = makeApp({ company: SECRET });
  expect((await req(app, 'PUT', '/api/payments/company/internal', COMMERCIAL, INTERNE)).status).toBe(403);
  expect((await req(app, 'PUT', '/api/payments/company/internal', MGR,        INTERNE)).status).toBe(403);
});

test('le changement renvoie ancien ET nouveau last4 (trail sans IBAN complet)', async () => {
  const { app } = makeApp({ company: SECRET });
  await req(app, 'PUT', '/api/payments/company/internal', DAF, INTERNE);
  const r = await body<{ key: string; iban_last4: string; previous_last4: string | null }>(
    await req(app, 'PUT', '/api/payments/company/internal', DAF, AFFILIE),
  );
  expect(r.key).toBe('internal');
  expect(r.previous_last4).toBe('0189');
  expect(r.iban_last4).toBe('2606');
});

test('le DAF choisit l\'entité payeuse à l\'export', async () => {
  const { app, db } = makeApp({ company: SECRET });
  await req(app, 'PUT', '/api/payments/company/internal',  DAF, INTERNE);
  await req(app, 'PUT', '/api/payments/company/affiliate', DAF, AFFILIE);

  const id1 = await seedExportable(db, 42, 500);
  const xml1 = await (await req(app, 'POST', '/api/payments/sepa', DAF, { statementIds: [id1], payer: 'affiliate' })).text();
  expect(debtorIban(xml1)).toBe(AFFILIE.iban);

  const id2 = await seedExportable(db, 43, 500);
  const xml2 = await (await req(app, 'POST', '/api/payments/sepa', DAF, { statementIds: [id2], payer: 'internal' })).text();
  expect(debtorIban(xml2)).toBe(INTERNE.iban);
});

test('payer omis → entité interne (compatibilité)', async () => {
  const { app, db } = makeApp({ company: SECRET });
  await req(app, 'PUT', '/api/payments/company/internal', DAF, INTERNE);
  const id = await seedExportable(db, 42, 500);
  const xml = await (await req(app, 'POST', '/api/payments/sepa', DAF, { statementIds: [id] })).text();
  expect(debtorIban(xml)).toBe(INTERNE.iban);
});

test('re-téléchargement : MÊME débiteur que l\'export d\'origine, même si la config a changé depuis', async () => {
  const { app, db } = makeApp({ company: SECRET });
  await req(app, 'PUT', '/api/payments/company/affiliate', DAF, AFFILIE);
  const id = await seedExportable(db, 42, 500);
  await req(app, 'POST', '/api/payments/sepa', DAF, { statementIds: [id], payer: 'affiliate' });

  // La config de l'entité affiliés change APRÈS l'export…
  await req(app, 'PUT', '/api/payments/company/affiliate', DAF, INTERNE);
  const [s] = await db.select().from(commissionStatements);
  const xml = await (await req(app, 'POST', '/api/payments/sepa/redownload', DAF, { batchId: s.sepaBatchId })).text();
  // …le lot rejoué reste sur l'entité CHOISIE à l'origine (clé 'affiliate'), donc sa valeur
  // courante — et JAMAIS le repli secret ni l'entité interne.
  expect(debtorIban(xml)).toBe(INTERNE.iban);   // la clé 'affiliate' pointe désormais ce compte
  expect(debtorIban(xml)).not.toBe(SECRET.iban);
  expect(s.sepaPayer).toBe('affiliate');        // l'entité choisie est bien FIGÉE sur le relevé
});

test('aucun compte (ni base ni secret) → export refusé en 503', async () => {
  const { app, db } = makeApp();
  const id = await seedExportable(db, 42, 500);
  expect((await req(app, 'POST', '/api/payments/sepa', DAF, { statementIds: [id] })).status).toBe(503);
});
