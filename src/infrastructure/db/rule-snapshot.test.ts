// Garde-fou d'IDEMPOTENCE de l'historisation : une règle, snapshottée (snapshotOf) puis
// reconstruite (ruleFromSnapshot), doit produire le MÊME résultat moteur que l'originale.
// Si un jour le moteur lit un champ que le snapshot ne capture pas, ce test casse → la
// dérive ne peut pas passer en silence (et donc un recompute futur reste fidèle au calcul
// initial). On teste un producteur (formule sur lines.* + condition) ET un modifieur.
import { test, expect } from 'bun:test';
import { RuleEngine, type RuleRecord } from '../../domain/rule-engine';
import { ConditionType, ConclusionType, type Rule, type RuleSet } from '../../domain/rule';
import { snapshotOf, ruleFromSnapshot } from './rule-snapshot';

const engine = new RuleEngine();
const set: RuleSet = { id: 1, name: 's', enabled: true, dataSourceId: 1, conditions: [] };

const producer: Rule = {
  id: 42, name: 'PV', priority: 5, enabled: true, archived: false, currentVersionId: 7,
  ruleSetId: 1, conditionMode: 'each_any_line',
  conditions: [{ type: ConditionType.FieldGte, params: { field: 'lines.power_kwc', value: 3 }, dataSourceId: null, sortOrder: 0 }],
  conclusion: { params: { kind: ConclusionType.Formula, base: { kind: 'field', field: 'lines.total_ht' }, multipliers: [{ kind: 'fixed', amount: 0.1 }], additions: [] } },
};
const modifier: Rule = {
  id: 43, name: 'bonus', priority: 1, enabled: true, archived: false, currentVersionId: 8,
  ruleSetId: 1, conditionMode: 'each_any_line',
  conditions: [{ type: ConditionType.FieldExists, params: { field: 'id' }, dataSourceId: null, sortOrder: 0 }],
  conclusion: { params: { kind: ConclusionType.Modifier, operation: 'multiply', value: 1.2 } },
};
const records: RuleRecord[] = [{ id: 1, lines: [{ power_kwc: 6, total_ht: 9000 }] }];

test('snapshot → règle reconstruite = même résultat moteur (idempotence vs calcul initial)', () => {
  const rules = [producer, modifier];
  const live     = engine.calculate(records, [set], rules);
  const replayed = engine.calculate(records, [set], rules.map(r => ruleFromSnapshot(snapshotOf(r), r.id)));
  expect(replayed).toEqual(live);
});
