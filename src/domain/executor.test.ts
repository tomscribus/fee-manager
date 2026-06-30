import { test, expect, describe } from 'bun:test';
import { RuleExecutor } from './executor';
import { ConclusionType, type Conclusion } from './rule';

const exec = new RuleExecutor();
const run = (params: Conclusion['params'], item: Record<string, unknown>): number =>
  exec.compute({ params } as Conclusion, item);

// Bracket edge cases shared by the `Range` conclusion and the `range` formula
// term (both go through bracketAmount). These back the ITE grids: open-ended top
// tier (cap), below-first-tier → 0, and half-open [min, max) boundaries.
describe('range bracket lookup', () => {
  const brackets = [
    { min: 0,   max: 100, amount: 5 },
    { min: 100, max: 200, amount: 10 },
    { min: 200,           amount: 20 }, // open-ended top (no max)
  ];
  const range = (field: string): Conclusion['params'] =>
    ({ kind: ConclusionType.Range, field, brackets });

  test('a value inside a bracket returns its amount', () => {
    expect(run(range('p'), { p: 50 })).toBe(5);
    expect(run(range('p'), { p: 150 })).toBe(10);
  });

  test('min is inclusive, max is exclusive', () => {
    expect(run(range('p'), { p: 100 })).toBe(10);    // boundary belongs to upper tier
    expect(run(range('p'), { p: 99.99 })).toBe(5);
  });

  test('the open-ended top tier catches everything above it', () => {
    expect(run(range('p'), { p: 200 })).toBe(20);
    expect(run(range('p'), { p: 9999 })).toBe(20);
  });

  test('a value below every bracket returns 0', () => {
    expect(run(range('p'), { p: -1 })).toBe(0);
  });

  test('a missing field resolves to 0 and hits the bracket covering 0', () => {
    expect(run(range('p'), {})).toBe(5);             // 0 ∈ [0, 100)
  });

  // Le feed CRM sérialise des nombres en string ("150"). resolveAmount doit coercer comme
  // l'évaluateur — sinon la règle matche mais calcule 0 (commission perdue en silence).
  test('un champ numérique en STRING est coercé, pas traité comme 0', () => {
    expect(run(range('p'), { p: '150' })).toBe(10);  // "150" → bracket [100,200), pas 0→5
    expect(run(range('p'), { p: '50' })).toBe(5);
    expect(run(range('p'), { p: 'abc' })).toBe(5);   // non-nombre → 0 ∈ [0,100), inchangé
  });
});

// The ITE shape: surface × grid(price/m²), with an open-ended top tier.
describe('formula with a range multiplier', () => {
  const params: Conclusion['params'] = {
    kind: ConclusionType.Formula,
    base: { kind: 'field', field: 'surface' },
    multipliers: [{ kind: 'range', field: 'price_m2', brackets: [
      { min: 200, max: 210, amount: 25 },
      { min: 210,           amount: 31.67 },
    ] }],
    additions: [],
  };

  test('multiplies the base field by the looked-up tier', () => {
    expect(run(params, { surface: 100, price_m2: 205 })).toBe(2500);
    expect(run(params, { surface: 100, price_m2: 220 })).toBeCloseTo(3167, 5);
  });

  test('a price below all tiers yields 0 commission', () => {
    expect(run(params, { surface: 100, price_m2: 150 })).toBe(0);
  });
});

// computeDetailed() expose les termes résolus de la formule (générique) pour un
// affichage lisible « base × multiplicateurs (+ additions) = montant ».
describe('computeDetailed — décomposition générique des termes', () => {
  test('base + multiplicateur range : valeurs résolues (surface × €/m²)', () => {
    const params: Conclusion['params'] = {
      kind: ConclusionType.Formula,
      base: { kind: 'field', field: 'surface' },
      multipliers: [{ kind: 'range', field: 'price_m2', brackets: [{ min: 200, max: 210, amount: 16 }] }],
      additions: [],
    };
    const r = exec.computeDetailed({ params } as Conclusion, { surface: 60, price_m2: 205 });
    expect(r.amount).toBe(960);
    expect(r.terms).toEqual([
      { role: 'base',       kind: 'field', field: 'surface',  value: 60 },
      { role: 'multiplier', kind: 'range', field: 'price_m2', value: 16 }, // montant de tranche
    ]);
  });

  test('produit de deux champs + fixe (crépi : m² × prix × 10%)', () => {
    const params: Conclusion['params'] = {
      kind: ConclusionType.Formula,
      base: { kind: 'field', field: 'crepi_m2' },
      multipliers: [{ kind: 'field', field: 'crepi_prix' }, { kind: 'fixed', amount: 0.1 }],
      additions: [],
    };
    const r = exec.computeDetailed({ params } as Conclusion, { crepi_m2: 51, crepi_prix: 90 });
    expect(r.amount).toBeCloseTo(459, 5);
    expect(r.terms.map(t => t.value)).toEqual([51, 90, 0.1]);
  });

  test('conclusion fixed : pas de termes', () => {
    const r = exec.computeDetailed({ params: { kind: ConclusionType.Fixed, amount: 500 } } as Conclusion, {});
    expect(r).toEqual({ amount: 500, terms: [] });
  });
});
