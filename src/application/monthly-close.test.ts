// Clôture mensuelle (borne cumulative côté fees) : borne par mois, date de commissionnement
// par activité, rattrapage, non-double-comptage entre mois, created/existing, installDateKind.
// On injecte un MOTEUR stub (feed canné) + un repo réel bun-sqlite → on teste l'orchestration
// de StatementService sans CRM.
import { test, expect } from 'bun:test';
import { makeTestDb } from '../test-helpers/harness';
import { StatementRepository } from '../infrastructure/db/statement-repository';
import { StatementService } from './statement-service';
import type { DataSourceRepository } from '../infrastructure/db/data-source-repository';
import type { CommissionEngine, CommissionItem } from './commission-engine';

function makeService(feedItems: CommissionItem[]) {
  const repo = new StatementRepository(makeTestDb());
  const engine = { run: async () => feedItems } as unknown as CommissionEngine;
  const dataSourceRepo = {
    findAll: async () => [{ id: 1, url: 'https://x.test/estimates', roleFilters: [{ urlParam: 'crmuser_id' }] }],
  } as unknown as DataSourceRepository;
  return { service: new StatementService(repo, dataSourceRepo, engine), repo };
}

const pv = (id: number, project: number, pose: string, amount = 100): CommissionItem => ({
  data: { id, project_id: project, name: 'PV', installation_date: pose, total_ttc: 1000 },
  amount, rules: [], categories: ['PV'],
});
// mairie/acompte = date ou null. acompte_paye/accord_mairie dérivés de la présence de la date.
const ite = (id: number, project: number, mairie: string | null, acompte: string | null, amount = 200): CommissionItem => ({
  data: {
    id, project_id: project, name: 'ITE',
    accord_mairie: !!mairie, permit_date: mairie,
    acompte_paye: !!acompte, acompte_date: acompte,
  },
  amount, rules: [], categories: ['ITE'],
});
const ids = (s: { items: { dealProjectId: number | null }[] } | null) => (s?.items ?? []).map(i => i.dealProjectId);

test('borne mensuelle : un devis daté après fin de mois est exclu', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15'), pv(2, 20, '2026-08-03')]);
  const r = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(r.created).toBe(true);
  expect(ids(r.statement)).toEqual([1]);   // le devis d'août (2) est écarté
});

test('rattrapage cumulatif : un devis d\'un mois passé est capté au run suivant', async () => {
  const { service } = makeService([pv(1, 10, '2026-06-20')]);
  const r = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(ids(r.statement)).toEqual([1]);   // juin ≤ fin juillet → présent
});

test('ITE borné sur max(mairie, acompte) : acompte juillet + mairie août → exclu de juillet, présent en août', async () => {
  const { service } = makeService([ite(1, 10, '2026-08-05', '2026-07-10')]);
  const juil = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(juil.statement).toBeNull();       // pas commissionnable en juillet (mairie = août)
  const aout = await service.generateForPerson(9, 'X', 0, '2026-08-31');
  expect(aout.created).toBe(true);
  expect(ids(aout.statement)).toEqual([1]);
});

test('pas de double-comptage entre mois : un devis compté en juillet n\'est pas repris en août', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15')]);
  const juil = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(ids(juil.statement)).toEqual([1]);
  // Août : le devis (≤ fin août) est déjà sur le relevé juillet (encore `generated`) → exclu.
  const aout = await service.generateForPerson(9, 'X', 0, '2026-08-31');
  expect(aout.statement).toBeNull();
});

test('deux mois distincts : juillet ouvert ne bloque pas la génération d\'août', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15'), pv(2, 20, '2026-08-10')]);
  const juil = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  const aout = await service.generateForPerson(9, 'X', 0, '2026-08-31');
  expect(juil.created).toBe(true);
  expect(aout.created).toBe(true);
  expect(juil.statement!.id).not.toBe(aout.statement!.id);
  expect(ids(juil.statement)).toEqual([1]);
  expect(ids(aout.statement)).toEqual([2]);   // août ne contient QUE le devis d'août
});

test('régénérer le même mois encore ouvert = renvoie l\'existant (created=false)', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15')]);
  const a = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  const b = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(a.created).toBe(true);
  expect(b.created).toBe(false);
  expect(b.statement!.id).toBe(a.statement!.id);
});

test('le mois de référence (closingMonth) est stocké sur le relevé', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15')]);
  const r = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  expect(r.statement!.closingMonth).toBe('2026-07');
});

test('installDateKind : PV = pose ; ITE = acompte (affichage acompte-first)', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15'), ite(2, 20, '2026-06-01', '2026-07-10')]);
  const r = await service.generateForPerson(9, 'X', 0, '2026-07-31');
  const byId = new Map(r.statement!.items.map(i => [i.dealProjectId, i]));
  expect(byId.get(1)!.installDateKind).toBe('pose');
  expect(byId.get(1)!.installDate).toBe('2026-07-15');
  expect(byId.get(2)!.installDateKind).toBe('acompte');
  expect(byId.get(2)!.installDate).toBe('2026-07-10');
});

test('previewCommissions : éligibles du mois, hors déjà engagé (validé)', async () => {
  const { service, repo } = makeService([pv(1, 10, '2026-07-15'), pv(2, 20, '2026-07-20')]);
  // Devis 1 déjà sur un relevé VALIDÉ → engagé → exclu du prévisionnel.
  const st = await repo.create(9, 'X', [{ type: 'rule_commission', label: 'x', amount: 100, dealProjectId: 1 }], 0, '2026-07');
  await repo.transition(st.id, 'generated', 'validated');
  const preview = await service.previewCommissions(9, '2026-07-31');
  expect(preview.items.map(i => i.dealProjectId)).toEqual([2]);   // seul le non-engagé reste
  expect(preview.total).toBe(100);
});

test('previewCommissions : un devis sur un relevé CONTESTÉ ne réapparaît pas (visible dans Relevés)', async () => {
  const { service, repo } = makeService([pv(1, 10, '2026-07-15')]);
  const st = await repo.create(9, 'X', [{ type: 'rule_commission', label: 'x', amount: 100, dealProjectId: 1 }], 0, '2026-07');
  await repo.transition(st.id, 'generated', 'validated');
  await repo.transition(st.id, 'validated', 'contested');
  const preview = await service.previewCommissions(9);
  expect(preview.items).toHaveLength(0);   // contesté = visible dans Relevés → hors « à venir »
});

test('previewCommissions : exclut les devis au-delà de fin de mois', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15'), pv(2, 20, '2026-08-02')]);
  const preview = await service.previewCommissions(9, '2026-07-31');
  expect(preview.items.map(i => i.dealProjectId)).toEqual([1]);   // le devis d'août n'est pas "à venir" ce mois
});

test('generateBatch : distingue created (1er run) et existing (2e run même mois)', async () => {
  const { service } = makeService([pv(1, 10, '2026-07-15')]);
  const t1 = await service.generateBatch([{ crmuserId: 9, name: 'A' }], 8, '2026-07-31');
  expect(t1).toMatchObject({ created: 1, existing: 0, skipped: 0, failed: 0 });
  const t2 = await service.generateBatch([{ crmuserId: 9, name: 'A' }], 8, '2026-07-31');
  expect(t2).toMatchObject({ created: 0, existing: 1, skipped: 0, failed: 0 });
});
