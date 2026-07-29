// Anti-double-génération (#1) : index unique partiel = AU PLUS UN relevé « ouvert »
// (generated/contested) par commercial. Garde-fou DB contre la course check-then-create
// de generateForPerson — deux générations concurrentes ne peuvent pas créer deux relevés.
import { test, expect } from 'bun:test';
import { makeApp } from '../test-helpers/harness';
import { StatementRepository } from '../infrastructure/db/statement-repository';

const item = (label: string, amount: number) =>
  ({ type: 'rule_commission' as const, label, amount });

test('un seul relevé OUVERT par commercial : 2e create concurrent rejeté (UNIQUE)', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  await repo.create(7, 'X', [item('a', 10)]);
  // 2e relevé ouvert pour le même commercial → bloqué par l'index partiel
  expect(repo.create(7, 'X', [item('b', 20)])).rejects.toThrow(/UNIQUE/i);
});

test('après validation (sort de « ouvert »), une nouvelle génération est permise', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const s1 = await repo.create(8, 'X', [item('a', 10)]);
  await repo.transition(s1.id, 'generated', 'validated');   // quitte l'état ouvert
  const s2 = await repo.create(8, 'X', [item('b', 20)]);     // OK : plus de relevé ouvert
  expect(s2.id).not.toBe(s1.id);
});

// Clôture mensuelle : le garde-fou est PAR (commercial, mois). Deux mois peuvent être ouverts
// en même temps ; deux relevés ouverts du MÊME mois sont bloqués.
test('deux mois différents ouverts en même temps = OK', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  const juil = await repo.create(9, 'X', [item('a', 10)], 0, '2026-07');
  const aout = await repo.create(9, 'X', [item('b', 20)], 0, '2026-08');   // août pas bloqué par juillet ouvert
  expect(aout.id).not.toBe(juil.id);
});

test('deux relevés ouverts du MÊME mois = rejeté (UNIQUE)', async () => {
  const { db } = makeApp();
  const repo = new StatementRepository(db);
  await repo.create(9, 'X', [item('a', 10)], 0, '2026-07');
  expect(repo.create(9, 'X', [item('b', 20)], 0, '2026-07')).rejects.toThrow(/UNIQUE/i);
});
