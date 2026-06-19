import { test, expect } from 'bun:test';
import { lintRules, type LintWarning } from './rule-lint';
import { ConditionType, ConclusionType, type Rule, type Condition } from './rule';

const cond = (field: string, type: ConditionType, value?: unknown): Condition =>
  ({ type, params: { field, ...(value !== undefined ? { value } : {}) } as never, dataSourceId: null, sortOrder: 0 });

let nextId = 1;
const mod = (setId: number, name: string, conds: Condition[], priority = 1): Rule =>
  ({ id: nextId++, name, priority, enabled: true, ruleSetId: setId, conditionMode: 'each_any_line',
     archived: false, currentVersionId: null,
     conditions: conds, conclusion: { params: { kind: ConclusionType.Modifier, operation: 'multiply', value: 1 } as never } });
const prod = (setId: number, name: string, conds: Condition[], priority: number): Rule =>
  ({ id: nextId++, name, priority, enabled: true, ruleSetId: setId, conditionMode: 'each_any_line',
     archived: false, currentVersionId: null,
     conditions: conds, conclusion: { params: { kind: ConclusionType.Fixed, amount: 100 } as never } });

const kinds = (w: LintWarning[]) => w.map(x => x.kind);

test('modificateurs même champ, valeurs eq différentes → disjoints, pas de warning', () => {
  const w = lintRules([
    mod(1, 'lead=GV', [cond('affiliation_lead', ConditionType.FieldEq, 'Groupe Verlaine')]),
    mod(1, 'lead=Agence', [cond('affiliation_lead', ConditionType.FieldEq, 'Mon agence')]),
  ]);
  expect(w).toHaveLength(0);
});

test('boost: disjoints si UN champ diffère (lead), même si vente identique', () => {
  const w = lintRules([
    mod(1, 'GV+MonAgence', [cond('affiliation_lead', ConditionType.FieldEq, 'Groupe Verlaine'), cond('commercial_origin', ConditionType.FieldEq, 'Mon agence')]),
    mod(1, 'Agence+MonAgence', [cond('affiliation_lead', ConditionType.FieldEq, 'Mon agence'), cond('commercial_origin', ConditionType.FieldEq, 'Mon agence')]),
  ]);
  expect(w).toHaveLength(0);
});

test('boost qui se chevauche (mêmes valeurs) → warning modifier_overlap', () => {
  const w = lintRules([
    mod(1, 'A', [cond('affiliation_lead', ConditionType.FieldEq, 'Mon agence'), cond('commercial_origin', ConditionType.FieldEq, 'Mon agence')]),
    mod(1, 'B', [cond('affiliation_lead', ConditionType.FieldEq, 'Mon agence'), cond('commercial_origin', ConditionType.FieldEq, 'Mon agence')]),
  ]);
  expect(kinds(w)).toEqual(['modifier_overlap']);
});

test('familles différentes (boost vs zone) ne sont PAS comparées → pas de faux positif', () => {
  const w = lintRules([
    mod(1, 'boost', [cond('affiliation_lead', ConditionType.FieldEq, 'Mon agence'), cond('commercial_origin', ConditionType.FieldEq, 'Mon agence')]),
    mod(1, 'zone', [cond('zone_type', ConditionType.FieldEq, 'zone_autre_affilie')]),
  ]);
  expect(w).toHaveLength(0);
});

test('intervalles numériques disjoints (>=200 vs <160) → pas de warning', () => {
  const w = lintRules([
    mod(1, 'haut', [cond('ite_prix_ttc_m2', ConditionType.FieldGte, '200')]),
    mod(1, 'bas', [cond('ite_prix_ttc_m2', ConditionType.FieldLt, '160')]),
  ]);
  expect(w).toHaveLength(0);
});

test('intervalles numériques qui se croisent → warning', () => {
  const w = lintRules([
    mod(1, 'a', [cond('p', ConditionType.FieldGte, '100')]),
    mod(1, 'b', [cond('p', ConditionType.FieldLte, '150')]),
  ]);
  expect(kinds(w)).toEqual(['modifier_overlap']);
});

test('productrices même priorité qui se chevauchent → producing_ambiguous', () => {
  const w = lintRules([
    prod(1, 'P1', [cond('lines.power_kwc', ConditionType.FieldGte, '3')], 5),
    prod(1, 'P2', [cond('lines.power_kwc', ConditionType.FieldGte, '3')], 5),
  ]);
  expect(kinds(w)).toEqual(['producing_ambiguous']);
});

test('productrices de priorités différentes → pas de warning (précédence voulue)', () => {
  const w = lintRules([
    prod(1, 'spécifique', [cond('lines.material_brand', ConditionType.FieldEq, 'OFFRE AUTONOME')], 3),
    prod(1, 'générique', [cond('lines.power_kwc', ConditionType.FieldGte, '3')], 4),
  ]);
  expect(w).toHaveLength(0);
});
