import { ConditionType, ConclusionType, type Rule, type Condition } from './rule';

// Analyse STATIQUE des règles (hors chemin de calcul) : détecte les
// chevauchements qui ne tiennent aujourd'hui que par convention sur les
// conditions, et donc fragiles.
//
// - modifier_overlap : deux modificateurs d'un même groupe ET de même « famille »
//   (mêmes champs contraints) peuvent s'appliquer ENSEMBLE → double application
//   silencieuse (ex. deux boosts lead×vente qui se multiplient).
// - producing_ambiguous : deux règles productrices d'un même groupe, de même
//   PRIORITÉ, peuvent matcher le même devis → gagnant non déterministe.
export type LintWarning = {
  ruleSetId: number;
  kind: 'modifier_overlap' | 'producing_ambiguous';
  ruleA: { id: number; name: string };
  ruleB: { id: number; name: string };
  fields: string[];
  detail: string;
};

type Atom = { op: ConditionType; value?: unknown; values?: unknown[] };

const RANGE_OPS = [ConditionType.FieldGt, ConditionType.FieldGte, ConditionType.FieldLt, ConditionType.FieldLte];

function num(v: unknown): number {
  return typeof v === 'number' ? v : parseFloat(String(v));
}

function fieldOf(c: Condition): string | null {
  const f = (c.params as { field?: string }).field;
  return f ?? null;
}

function constraintsByField(conds: Condition[]): Map<string, Atom[]> {
  const m = new Map<string, Atom[]>();
  for (const c of conds) {
    const field = fieldOf(c);
    if (!field) continue;
    const p = c.params as { value?: unknown; values?: unknown[] };
    if (!m.has(field)) m.set(field, []);
    m.get(field)!.push({ op: c.type, value: p.value, values: p.values });
  }
  return m;
}

// Une valeur eq satisfait-elle un atome ?
function eqSatisfies(v: unknown, a: Atom): boolean {
  switch (a.op) {
    case ConditionType.FieldEq:      return String(v) === String(a.value);
    case ConditionType.FieldNeq:     return String(v) !== String(a.value);
    case ConditionType.FieldGt:      return num(v) >  num(a.value);
    case ConditionType.FieldGte:     return num(v) >= num(a.value);
    case ConditionType.FieldLt:      return num(v) <  num(a.value);
    case ConditionType.FieldLte:     return num(v) <= num(a.value);
    case ConditionType.FieldIn:      return (a.values ?? []).map(String).includes(String(v));
    case ConditionType.FieldContains:return String(v).includes(String(a.value));
    case ConditionType.FieldExists:  return v != null;
    default:                         return true;
  }
}

// La conjonction de contraintes sur UN champ est-elle satisfiable ?
function satisfiable(atoms: Atom[]): boolean {
  // Si une égalité est présente, la valeur est figée : on teste tout dessus.
  const eqs = atoms.filter(a => a.op === ConditionType.FieldEq);
  if (eqs.length) {
    if (new Set(eqs.map(a => String(a.value))).size > 1) return false; // eq contradictoires
    const v = eqs[0].value;
    return atoms.every(a => a.op === ConditionType.FieldEq || eqSatisfies(v, a));
  }
  // Sinon : intervalle numérique issu des gt/gte/lt/lte (borne basse max, haute min).
  let lo = -Infinity, loStrict = false, hi = Infinity, hiStrict = false, numeric = false;
  for (const a of atoms) {
    if (!RANGE_OPS.includes(a.op)) continue;
    const n = num(a.value);
    if (Number.isNaN(n)) continue;
    numeric = true;
    if (a.op === ConditionType.FieldGt || a.op === ConditionType.FieldGte) {
      const strict = a.op === ConditionType.FieldGt;
      if (n > lo) { lo = n; loStrict = strict; } else if (n === lo) { loStrict = loStrict || strict; }
    } else {
      const strict = a.op === ConditionType.FieldLt;
      if (n < hi) { hi = n; hiStrict = strict; } else if (n === hi) { hiStrict = hiStrict || strict; }
    }
  }
  if (numeric) {
    if (lo > hi) return false;
    if (lo === hi && (loStrict || hiStrict)) return false; // intervalle vide (ex. >=200 et <200)
  }
  // neq / in / contains / exists sans eq : conservateur → satisfiable.
  return true;
}

// Deux règles sont PROUVÉES disjointes s'il existe un champ contraint par les deux
// dont les contraintes combinées sont insatisfiables.
function provablyDisjoint(a: Rule, b: Rule): { disjoint: boolean; field?: string } {
  const fa = constraintsByField(a.conditions);
  const fb = constraintsByField(b.conditions);
  for (const [field, atomsA] of fa) {
    const atomsB = fb.get(field);
    if (!atomsB) continue;
    if (!satisfiable([...atomsA, ...atomsB])) return { disjoint: true, field };
  }
  return { disjoint: false };
}

const isModifier  = (r: Rule) => r.conclusion?.params.kind === ConclusionType.Modifier;
const isProducing = (r: Rule) => !!r.conclusion && r.conclusion.params.kind !== ConclusionType.Modifier;

// Signature de famille = ensemble trié des champs contraints (déduit, sans
// métadonnée). On ne compare que les modificateurs de MÊME signature : boost
// {affiliation_lead, commercial_origin} vs zone {zone_type} ne sont pas comparés
// (ils cumulent volontairement).
function signature(r: Rule): string {
  return [...new Set(r.conditions.map(fieldOf).filter(Boolean) as string[])].sort().join('|');
}

function sharedFields(a: Rule, b: Rule): string[] {
  const fb = new Set(b.conditions.map(fieldOf).filter(Boolean) as string[]);
  return [...new Set(a.conditions.map(fieldOf).filter(Boolean) as string[])].filter(f => fb.has(f));
}

export function lintRules(rules: Rule[]): LintWarning[] {
  const warnings: LintWarning[] = [];
  const bySet = new Map<number, Rule[]>();
  for (const r of rules) {
    if (!bySet.has(r.ruleSetId)) bySet.set(r.ruleSetId, []);
    bySet.get(r.ruleSetId)!.push(r);
  }

  for (const [ruleSetId, setRules] of bySet) {
    // 1) Modificateurs : par famille (signature), avertir les paires non disjointes.
    //    On ignore les modificateurs SANS condition (ils s'appliquent toujours =
    //    cumul voulu, pas une famille exclusive).
    const mods = setRules.filter(r => isModifier(r) && r.conditions.length > 0);
    const bySig = new Map<string, Rule[]>();
    for (const m of mods) {
      const s = signature(m);
      if (!bySig.has(s)) bySig.set(s, []);
      bySig.get(s)!.push(m);
    }
    for (const family of bySig.values()) {
      for (let i = 0; i < family.length; i++)
        for (let j = i + 1; j < family.length; j++) {
          if (!provablyDisjoint(family[i], family[j]).disjoint) {
            warnings.push({
              ruleSetId, kind: 'modifier_overlap',
              ruleA: { id: family[i].id, name: family[i].name },
              ruleB: { id: family[j].id, name: family[j].name },
              fields: sharedFields(family[i], family[j]),
              detail: 'Ces deux modificateurs (même famille de champs) peuvent matcher le même devis et se cumuler.',
            });
          }
        }
    }

    // 2) Productrices de MÊME priorité qui peuvent matcher le même devis.
    const prods = setRules.filter(isProducing);
    for (let i = 0; i < prods.length; i++)
      for (let j = i + 1; j < prods.length; j++) {
        if (prods[i].priority !== prods[j].priority) continue;
        if (!provablyDisjoint(prods[i], prods[j]).disjoint) {
          warnings.push({
            ruleSetId, kind: 'producing_ambiguous',
            ruleA: { id: prods[i].id, name: prods[i].name },
            ruleB: { id: prods[j].id, name: prods[j].name },
            fields: sharedFields(prods[i], prods[j]),
            detail: `Deux productrices de priorité ${prods[i].priority} peuvent matcher le même devis → gagnant non déterministe.`,
          });
        }
      }
  }

  return warnings;
}
