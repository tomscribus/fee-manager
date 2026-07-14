// Montants en CENTIMES (entier) — exactitude financière : aucune dérive flottante
// sur la somme/le total/la somme de contrôle SEPA. L'app travaille en euros ;
// la conversion est transparente (customType Drizzle).
import { test, expect } from 'bun:test';
import { buildSepaXml } from './sepa';
import { makeApp } from '../test-helpers/harness';
import { StatementRepository } from '../infrastructure/db/statement-repository';

test('SEPA : somme de contrôle exacte (0.1 + 0.2 = 0.30, pas de 0.30000…)', () => {
  const xml = buildSepaXml(
    { name: 'Co', iban: 'FR7600000000000000000000000', bic: 'BICXXFRPP' },
    [
      { name: 'A', iban: 'FR7611111111111111111111111', amount: 0.1, remittance: 'r' },
      { name: 'B', iban: 'FR7622222222222222222222222', amount: 0.2, remittance: 'r' },
    ],
    { msgId: 'TEST-BATCH', at: new Date('2026-06-01T00:00:00Z') },
  );
  expect(xml).toContain('<CtrlSum>0.30</CtrlSum>');
  expect(xml).not.toContain('0.30000');
  expect(xml).toContain('<InstdAmt Ccy="EUR">0.10</InstdAmt>');
});

test('relevé : stocké en centimes, total = somme des lignes arrondies (exact)', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const s = await repo.create(1, 'x', [
    { type: 'rule_commission', label: 'a', amount: 0.1 },
    { type: 'rule_commission', label: 'b', amount: 0.2 },
    { type: 'rule_commission', label: 'c', amount: 999.167 },   // arrondi ½ haut → 999.17
  ]);
  // exposé en euros, arrondi au centime
  expect(s.items.map(i => i.amount).sort((a, b) => a - b)).toEqual([0.1, 0.2, 999.17]);
  // total exact (0.1 + 0.2 + 999.17), AUCUNE dérive flottante
  expect(s.total).toBe(999.47);
  const reloaded = await repo.findById(s.id);
  expect(reloaded!.total).toBe(999.47);
});
