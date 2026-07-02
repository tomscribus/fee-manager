import { test, expect, describe } from 'bun:test';
import { RuleEngine, type RuleRecord } from './rule-engine';
import {
  ConditionType,
  ConclusionType,
  type Rule,
  type RuleSet,
  type Condition,
  type Conclusion,
  type ConditionParams,
} from './rule';

const engine = new RuleEngine();

// ── fixtures ──────────────────────────────────────────────────────────────────

function cond(type: ConditionType, params: ConditionParams): Condition {
  return { type, params, dataSourceId: null, sortOrder: 0 };
}

function rule(o: Partial<Rule> & { id: number; ruleSetId: number; conclusion: Conclusion }): Rule {
  return {
    name:          `rule-${o.id}`,
    priority:      0,
    enabled:       true,
    archived:      false,
    currentVersionId: null,
    conditionMode: 'each_any_line',
    conditions:    [],
    ...o,
  };
}

function ruleSet(
  id: number,
  conditions: Condition[] = [],
  mode: RuleSet['mode'] = 'cumulative',
  priority = 0,
): RuleSet {
  return { id, name: `set-${id}`, enabled: true, mode, priority, dataSourceId: 1, conditions };
}

const fixed    = (amount: number): Conclusion => ({ params: { kind: ConclusionType.Fixed, amount } });
const modifier = (operation: 'multiply' | 'add' | 'subtract', value: number): Conclusion =>
  ({ params: { kind: ConclusionType.Modifier, operation, value } });
const alwaysTrue = cond(ConditionType.FieldExists, { field: 'id' });

// ── producing rules ─────────────────────────────────────────────────────────

describe('producing rules', () => {
  test('highest-priority matching rule wins, lower-priority skipped (first-match)', () => {
    const rules = [
      rule({ id: 11, ruleSetId: 1, priority: 1, conditions: [alwaysTrue], conclusion: fixed(50) }),
      rule({ id: 10, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(100) }),
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules);
    expect(out.amount).toBe(100);
    expect(out.rules.map(r => r.ruleId)).toEqual([10]);
  });

  test('formula conclusion computes against the matching line', () => {
    const r = rule({
      id: 10, ruleSetId: 1,
      conditions: [cond(ConditionType.FieldGte, { field: 'lines.power_kwc', value: 3 })],
      conclusion: { params: { kind: ConclusionType.Formula, base: { kind: 'field', field: 'lines.total_ht' }, multipliers: [{ kind: 'fixed', amount: 0.1 }], additions: [] } },
    });
    const record: RuleRecord = { id: 1, lines: [{ power_kwc: 6, total_ht: 9991.67 }] };
    const [out] = engine.calculate([record], [ruleSet(1)], [r]);
    expect(out.amount).toBeCloseTo(999.167, 3);
  });

  test('aggregate sum : conclusion appliquée à CHAQUE ligne matchée puis sommée', () => {
    const r = rule({
      id: 10, ruleSetId: 1,
      conditions: [cond(ConditionType.FieldEq, { field: 'lines.material_category', value: 'split' })],
      conclusion: {
        aggregate: 'sum',
        params: { kind: ConclusionType.Formula, base: { kind: 'fixed', amount: 150 }, multipliers: [{ kind: 'field', field: 'lines.quantity' }], additions: [] },
      },
    });
    const record: RuleRecord = { id: 1, lines: [
      { material_category: 'split', quantity: 2 },
      { material_category: 'split', quantity: 3 },
      { material_category: 'gaine', quantity: 5 },   // pas un split → ignorée
    ] };
    const [out] = engine.calculate([record], [ruleSet(1)], [r]);
    expect(out.amount).toBe(750);   // 150×2 + 150×3 ; la ligne gaine n'entre pas
  });

  test('aggregate sum sans condition-ligne : repli sur la ligne primaire (une fois)', () => {
    const r = rule({
      id: 10, ruleSetId: 1,
      conditions: [alwaysTrue],   // record-level, aucune condition lines.*
      conclusion: { aggregate: 'sum', params: { kind: ConclusionType.Fixed, amount: 150 } },
    });
    const record: RuleRecord = { id: 1, lines: [{ quantity: 2 }, { quantity: 3 }] };
    const [out] = engine.calculate([record], [ruleSet(1)], [r]);
    expect(out.amount).toBe(150);   // pas de condition-ligne → fallback → 150 une seule fois
  });

  test('record earning nothing is excluded', () => {
    const r = rule({ id: 10, ruleSetId: 1, conditions: [cond(ConditionType.FieldEq, { field: 'category', value: 'X' })], conclusion: fixed(100) });
    expect(engine.calculate([{ id: 1, category: 'Y', lines: [] }], [ruleSet(1)], [r])).toHaveLength(0);
  });

  test('the matched record is returned as data (with its lines)', () => {
    const r = rule({ id: 10, ruleSetId: 1, conditions: [alwaysTrue], conclusion: fixed(5) });
    const record: RuleRecord = { id: 1, name: 'X', lines: [{ a: 1 }] };
    const [out] = engine.calculate([record], [ruleSet(1)], [r]);
    expect(out.data).toEqual(record);
  });
});

// ── modifiers ────────────────────────────────────────────────────────────────

describe('modifiers', () => {
  test('apply after the producing rule and are recorded with op/value and net delta', () => {
    const rules = [
      rule({ id: 10, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(100) }),
      rule({ id: 20, ruleSetId: 1, conditions: [alwaysTrue], conclusion: modifier('multiply', 1.5) }),
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules);
    expect(out.amount).toBe(150);
    expect(out.rules).toEqual([
      { ruleId: 10, ruleName: 'rule-10', amount: 100 },
      { ruleId: 20, ruleName: 'rule-20', amount: 50, op: 'multiply', value: 1.5 },
    ]);
  });

  test('amount clamps at 0 and deltas sum to the total', () => {
    const rules = [
      rule({ id: 10, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(100) }),
      rule({ id: 21, ruleSetId: 1, priority: 4, conditions: [alwaysTrue], conclusion: modifier('subtract', 300) }),
      rule({ id: 22, ruleSetId: 1, priority: 3, conditions: [alwaysTrue], conclusion: modifier('add', 50) }),
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules);
    expect(out.amount).toBe(50);
    expect(out.rules.map(r => r.amount)).toEqual([100, -100, 50]);
  });

  test('modifiers do not apply when the set produced nothing', () => {
    const rules = [rule({ id: 20, ruleSetId: 1, conditions: [alwaysTrue], conclusion: modifier('add', 99) })];
    expect(engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules)).toHaveLength(0);
  });
});

// ── condition matching ───────────────────────────────────────────────────────

describe('rule set gate', () => {
  test('a failing set condition stops all its rules', () => {
    const set = ruleSet(1, [cond(ConditionType.FieldEq, { field: 'category', value: 'PV' })]);
    const r   = rule({ id: 10, ruleSetId: 1, conditions: [alwaysTrue], conclusion: fixed(100) });
    expect(engine.calculate([{ id: 1, category: 'PAC', lines: [] }], [set], [r])).toHaveLength(0);
  });
});

// ── multiple rule sets ────────────────────────────────────────────────────────

describe('rule sets sum independently', () => {
  test('amounts from different sets add up, each with its own modifiers (ITE core + crépi)', () => {
    const rules = [
      // set 1: produces 100, then halved by its own modifier → 50
      rule({ id: 1, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(100) }),
      rule({ id: 2, ruleSetId: 1, priority: 1, conditions: [alwaysTrue], conclusion: modifier('multiply', 0.5) }),
      // set 2: produces 30, untouched by set 1's modifier
      rule({ id: 3, ruleSetId: 2, conditions: [alwaysTrue], conclusion: fixed(30) }),
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1), ruleSet(2)], rules);
    expect(out.amount).toBe(80); // 50 + 30
    expect(out.rules.map(r => r.ruleId)).toEqual([1, 2, 3]);
  });
});

describe('line targeting', () => {
  const record: RuleRecord = { id: 1, lines: [{ brand: 'A', price: 100 }, { brand: 'B', price: -600 }] };
  const conds = [
    cond(ConditionType.FieldEq,  { field: 'lines.brand', value: 'A' }),
    cond(ConditionType.FieldLte, { field: 'lines.price', value: -500 }),
  ];

  test('all_same_line requires both conditions on the SAME line (no match across lines)', () => {
    const r = rule({ id: 10, ruleSetId: 1, conditionMode: 'all_same_line', conditions: conds, conclusion: fixed(10) });
    expect(engine.calculate([record], [ruleSet(1)], [r])).toHaveLength(0);
  });

  test('each_any_line lets conditions match different lines', () => {
    const r = rule({ id: 10, ruleSetId: 1, conditionMode: 'each_any_line', conditions: conds, conclusion: fixed(10) });
    const [out] = engine.calculate([record], [ruleSet(1)], [r]);
    expect(out.amount).toBe(10);
  });
});

// ── formula with a range term (grid × field) ──────────────────────────────────

describe('formula range term', () => {
  test('multiplies a field by a bracket lookup (ITE: surface × grid(price/m²))', () => {
    const r = rule({
      id: 10, ruleSetId: 1, conditions: [alwaysTrue],
      conclusion: { params: {
        kind: ConclusionType.Formula,
        base: { kind: 'field', field: 'surface' },
        multipliers: [{ kind: 'range', field: 'price_m2', brackets: [
          { min: 0,   max: 160, amount: 1 },
          { min: 160, max: 165, amount: 4.1667 },
          { min: 165, max: 170, amount: 6 },
        ] }],
        additions: [],
      } },
    });
    // 167 €/m² → bracket [165,170) → 6 ; × surface 100 = 600
    const [out] = engine.calculate([{ id: 1, surface: 100, price_m2: 167, lines: [] }], [ruleSet(1)], [r]);
    expect(out.amount).toBe(600);
  });
});

// ── consommation : commission nette ≤ 0 (#3) ──────────────────────────────────

describe('consumption (commission <= 0)', () => {
  test('a matching rule computing 0 CONSUMES the slot — lower-priority rule does NOT fire', () => {
    const rules = [
      rule({ id: 10, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(0)   }), // prioritaire, calcule 0
      rule({ id: 11, ruleSetId: 1, priority: 1, conditions: [alwaysTrue], conclusion: fixed(100) }), // inférieure
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules);
    expect(out.amount).toBe(0);                          // consommé à 0 (PAS 100)
    expect(out.rules.map(r => r.ruleId)).toEqual([10]);  // 10 a consommé, 11 n'a pas tiré
  });

  test('a net-negative commission floors at 0 and the record is STILL produced (consumed, not dropped)', () => {
    const rules = [
      rule({ id: 10, ruleSetId: 1, priority: 5, conditions: [alwaysTrue], conclusion: fixed(100) }),
      rule({ id: 21, ruleSetId: 1, priority: 4, conditions: [alwaysTrue], conclusion: modifier('subtract', 300) }),
    ];
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], rules);
    expect(out).toBeDefined();    // produit (consommé) → dédupliqué, ne réapparaîtra pas
    expect(out.amount).toBe(0);   // 100 - 300 = -200 → planché à 0
  });

  test('a record matched by NO producing rule is still excluded (unchanged)', () => {
    const r = rule({ id: 20, ruleSetId: 1, conditions: [alwaysTrue], conclusion: modifier('add', 99) });
    expect(engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], [r])).toHaveLength(0);
  });

  test('a lines.* formula matched on a record with NO lines does not crash (NaN → 0, consumed)', () => {
    const r = rule({
      id: 10, ruleSetId: 1, conditions: [alwaysTrue],   // matche au niveau record
      conclusion: { params: { kind: ConclusionType.Formula, base: { kind: 'field', field: 'lines.total_ht' }, multipliers: [{ kind: 'fixed', amount: 0.1 }], additions: [] } },
    });
    const [out] = engine.calculate([{ id: 1, lines: [] }], [ruleSet(1)], [r]);   // aucune ligne
    expect(out).toBeDefined();
    expect(out.amount).toBe(0);                    // NaN planché à 0
    expect(Number.isFinite(out.amount)).toBe(true);
  });
});

// ── groupes EXCLUSIFS (court-circuit par devis) ─────────────────────────────────
describe('groupes exclusifs (court-circuit)', () => {
  const records: RuleRecord[] = [{ id: 1, lines: [{}] }];
  const always: Condition = cond(ConditionType.FieldExists, { field: 'id' });   // toujours vraie
  const fixed = (amount: number): Conclusion => ({ params: { kind: ConclusionType.Fixed, amount } });
  const prod  = (id: number, setId: number, amount: number) =>
    rule({ id, ruleSetId: setId, conditions: [always], conclusion: fixed(amount) });

  test('un exclusif qui PRODUIT court-circuite les cumulatifs (son résultat seul)', () => {
    const cumul = ruleSet(1, [], 'cumulative');
    const excl  = ruleSet(2, [], 'exclusive', 10);
    const [out] = engine.calculate(records, [cumul, excl], [prod(1, 1, 100), prod(2, 2, 500)]);
    expect(out.amount).toBe(500);                          // exclusif seul, 100 ignoré
    expect(out.rules.map(h => h.ruleId)).toEqual([2]);     // aucun hit du cumulatif
  });

  test('un exclusif qui NE produit PAS laisse la main aux cumulatifs', () => {
    const cumul = ruleSet(1, [], 'cumulative');
    const excl  = ruleSet(2, [], 'exclusive', 10);
    const noMatch = rule({ id: 2, ruleSetId: 2, conditions: [cond(ConditionType.FieldEq, { field: 'nope', value: 'x' })], conclusion: fixed(500) });
    const [out] = engine.calculate(records, [cumul, excl], [prod(1, 1, 100), noMatch]);
    expect(out.amount).toBe(100);                          // fallback cumulatif
  });

  test('entre exclusifs, la priorité la plus HAUTE gagne', () => {
    const a = ruleSet(1, [], 'exclusive', 5);
    const b = ruleSet(2, [], 'exclusive', 10);
    const [out] = engine.calculate(records, [a, b], [prod(1, 1, 300), prod(2, 2, 700)]);
    expect(out.amount).toBe(700);                          // priorité 10 > 5
  });

  test('un exclusif qui produit ≤0 consomme quand même (bypass, montant 0)', () => {
    const cumul = ruleSet(1, [], 'cumulative');
    const excl  = ruleSet(2, [], 'exclusive', 10);
    const [out] = engine.calculate(records, [cumul, excl], [prod(1, 1, 100), prod(2, 2, 0)]);
    expect(out.amount).toBe(0);                            // exclusif à 0 gagne, 100 ignoré
    expect(out.rules.map(h => h.ruleId)).toEqual([2]);
  });
});

// ── productrice SANS condition (catch-all / fallback) ───────────────────────────
describe('productrice sans condition (catch-all / fallback)', () => {
  const fixed = (amount: number): Conclusion => ({ params: { kind: ConclusionType.Fixed, amount } });

  test('sans condition = fallback : une conditionnelle plus prioritaire gagne, sinon le défaut tombe', () => {
    const set = ruleSet(1);   // groupe sans condition de groupe
    const specific = rule({ id: 1, ruleSetId: 1, priority: 10, conditions: [cond(ConditionType.FieldEq, { field: 'kind', value: 'A' })], conclusion: fixed(300) });
    const fallback = rule({ id: 2, ruleSetId: 1, priority: 0, conclusion: fixed(100) });   // 0 condition
    const [a] = engine.calculate([{ id: 1, kind: 'A', lines: [{}] }], [set], [specific, fallback]);
    expect(a.amount).toBe(300);                       // spécifique gagne (prio 10)
    const [b] = engine.calculate([{ id: 2, kind: 'B', lines: [{}] }], [set], [specific, fallback]);
    expect(b.amount).toBe(100);                       // sinon → fallback (prio 0, sans condition)
    expect(b.rules.map(h => h.ruleId)).toEqual([2]);
  });

  test('exclusif + productrice sans condition = valeur du champ, bypass (cas fee_fixed_amount)', () => {
    const set = ruleSet(1, [cond(ConditionType.FieldGt, { field: 'fee_fixed_amount', value: 0 })], 'exclusive', 100);
    const cumul = ruleSet(2, [], 'cumulative');
    const r = rule({ id: 1, ruleSetId: 1, conclusion: { params: { kind: ConclusionType.Formula, base: { kind: 'field', field: 'fee_fixed_amount' }, multipliers: [], additions: [] } } });
    const other = rule({ id: 2, ruleSetId: 2, conditions: [cond(ConditionType.FieldExists, { field: 'id' })], conclusion: fixed(999) });
    const [out] = engine.calculate([{ id: 1, fee_fixed_amount: 4200, lines: [{}] }], [set, cumul], [r, other]);
    expect(out.amount).toBe(4200);                    // = le champ, le cumulatif (999) est bypassé
    expect(out.rules.map(h => h.ruleId)).toEqual([1]);
  });
});
