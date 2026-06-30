// Lignes « consommées » (#3) : un devis traité par une règle à commission nette ≤ 0
// est persisté avec payable=false → vu par la DÉDUPLICATION (ne réapparaît plus) mais
// EXCLU de l'affichage du relevé et du total.
import { test, expect } from 'bun:test';
import { makeApp } from '../test-helpers/harness';
import { StatementRepository } from '../infrastructure/db/statement-repository';

test('une ligne consommée est persistée + comptée pour la dédup, mais cachée du relevé', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const s = await repo.create(9, 'X', [
    { type: 'rule_commission', label: 'payée',     amount: 100, dealProjectId: 111 },
    { type: 'rule_commission', label: 'consommée', amount: 0, payable: false, dealProjectId: 222 },
  ]);

  // Affichage : seule la ligne payable apparaît, et le total l'ignore.
  expect(s.items.map(i => i.dealProjectId)).toEqual([111]);
  expect(s.total).toBe(100);

  // Dédup : les DEUX devis sont comptés (ne réapparaîtront pas) une fois le relevé validé.
  await repo.transition(s.id, 'generated', 'validated');
  const accounted = await repo.getAccountedProjectIds(9);
  expect([...accounted].sort((a, b) => a - b)).toEqual([111, 222]);
});

test('le total ignore les lignes consommées même à montant non nul (recalcTotal + create)', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const s = await repo.create(9, 'X', [
    { type: 'rule_commission', label: 'payée',     amount: 100, dealProjectId: 111 },
    { type: 'rule_commission', label: 'consommée', amount: 50, payable: false, dealProjectId: 222 },
  ]);
  expect(s.total).toBe(100);                                  // create : 100, pas 150
  expect((await repo.findById(s.id))!.total).toBe(100);       // recalcTotal aussi : 100
});

test('le grand-livre (ledger) exclut aussi les lignes consommées', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  await repo.create(9, 'X', [
    { type: 'rule_commission', label: 'payée',     amount: 100, dealProjectId: 111, quoteDate: '2026-06-01' },
    { type: 'rule_commission', label: 'consommée', amount: 0, payable: false, dealProjectId: 222, quoteDate: '2026-06-01' },
  ]);
  const ledger = await repo.ledgerItems({ commercialId: 9 });
  expect(ledger.map(r => r.dealProjectId)).toEqual([111]);
});

// Insertion chunkée (plafond de variables D1) : un relevé à beaucoup de lignes traverse
// plusieurs chunks → toutes les lignes doivent être persistées (aucune perdue au découpage).
// NB : bun-sqlite n'a pas la limite de variables de D1 ; ce test couvre la LOGIQUE de
// découpage, pas le plafond lui-même (à valider par une vraie génération sur D1).
test('insertion chunkée : un relevé à 23 lignes persiste les 23 lignes', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const items = Array.from({ length: 23 }, (_, n) =>
    ({ type: 'rule_commission' as const, label: `l${n}`, amount: n + 1, dealProjectId: n + 1 }));
  const s = await repo.create(5, 'X', items);
  expect(s.items).toHaveLength(23);
  expect(s.total).toBe(276);   // somme 1..23
});
