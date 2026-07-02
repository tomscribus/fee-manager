import { ConclusionType, type Condition, type Conclusion, type Rule, type RuleSet } from './rule';
import { RuleEvaluator } from './evaluator';
import { RuleExecutor, type FormulaTermDetail } from './executor';

// A record the engine evaluates rules against. May carry a `lines` array of
// sub-records (line items); line conditions/conclusions are evaluated per line.
export type RuleRecord = Record<string, unknown>;

export type RuleHit = {
  ruleId:   number;
  ruleName: string;
  amount:   number;                            // base amount for a producing rule, net delta for a modifier
  op?:      'multiply' | 'add' | 'subtract';   // set only for modifier rules
  value?:   number;                            // the modifier operand (e.g. 1.2, 200)
  terms?:   FormulaTermDetail[];               // resolved formula terms (producing rules) — for a readable breakdown
};

export type RuleOutcome = {
  data:   RuleRecord;   // the record the rules fired on
  amount: number;       // total amount across all rule sets
  rules:  RuleHit[];    // every rule that contributed, in order
};

type ModifierParams = { kind: ConclusionType.Modifier; operation: 'multiply' | 'add' | 'subtract'; value: number };

/**
 * Generic rule engine: given records, the active rule sets and rules, returns one
 * RuleOutcome per record matched by at least one producing rule (amount ≥ 0 ; un
 * montant 0 = devis « consommé » sans commission, à des fins de déduplication). Pure
 * (no I/O) and domain-agnostic — it knows nothing about commissions/estimates/CRM.
 */
export class RuleEngine {
  private readonly evaluator = new RuleEvaluator();
  private readonly executor  = new RuleExecutor();

  calculate(records: RuleRecord[], ruleSets: RuleSet[], rules: Rule[]): RuleOutcome[] {
    const rulesBySetId = new Map<number, Rule[]>();
    for (const rule of rules) {
      const bucket = rulesBySetId.get(rule.ruleSetId);
      if (bucket) bucket.push(rule);
      else rulesBySetId.set(rule.ruleSetId, [rule]);
    }

    return records.flatMap((record) => {
      const outcome = this.computeRecord(record, ruleSets, rulesBySetId);
      return outcome ? [outcome] : [];
    });
  }

  private computeRecord(
    record: RuleRecord,
    ruleSets: RuleSet[],
    rulesBySetId: Map<number, Rule[]>,
  ): RuleOutcome | null {
    const lines    = Array.isArray(record['lines']) ? (record['lines'] as RuleRecord[]) : [];
    const ctxLines: RuleRecord[] = lines.length > 0 ? lines : [{}];

    // Phase EXCLUSIVE (court-circuit) : les groupes `exclusive`, triés par priorité
    // décroissante. Le PREMIER qui PRODUIT gagne → on renvoie SON résultat seul POUR CE
    // DEVIS (bypass total des autres groupes). Le devis est consommé même si ≤ 0.
    const exclusive = ruleSets
      .filter(s => s.mode === 'exclusive')
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    for (const ruleSet of exclusive) {
      if (ruleSet.conditions.length > 0 &&
          !this.matchesAcrossLines(ruleSet.conditions, record, ctxLines, 'each_any_line')) continue;
      const set = this.computeRuleSet(rulesBySetId.get(ruleSet.id) ?? [], record, ctxLines);
      if (set.produced) {
        return { data: record, amount: Math.max(0, set.amount), rules: set.hits };
      }
    }

    // Phase CUMULATIVE (historique) : aucun exclusif n'a produit → on somme les groupes
    // cumulatifs qui matchent.
    const hits: RuleHit[] = [];
    let   total           = 0;
    let   produced        = false;   // au moins une règle PRODUCTRICE a matché

    for (const ruleSet of ruleSets) {
      if (ruleSet.mode === 'exclusive') continue;   // déjà évalués ci-dessus (n'ont pas produit)
      if (ruleSet.conditions.length > 0 &&
          !this.matchesAcrossLines(ruleSet.conditions, record, ctxLines, 'each_any_line')) continue;

      const set = this.computeRuleSet(rulesBySetId.get(ruleSet.id) ?? [], record, ctxLines);
      total += set.amount;
      hits.push(...set.hits);
      if (set.produced) produced = true;
    }

    // Aucune règle ne couvre ce devis → pas d'outcome (les devis non couverts restent
    // ignorés — comportement inchangé). Sinon on PRODUIT l'outcome même si le montant
    // est ≤ 0 (plancher 0) : le devis est « consommé » (dédupliqué, ne réapparaît plus)
    // mais ne donnera pas de ligne payable.
    if (!produced) return null;
    return { data: record, amount: Math.max(0, total), rules: hits };
  }

  // One rule set against one record: phase 1 picks the highest-priority matching
  // producing rule (first-match), phase 2 applies every matching modifier.
  private computeRuleSet(
    setRules: Rule[],
    record: RuleRecord,
    ctxLines: RuleRecord[],
  ): { amount: number; hits: RuleHit[]; produced: boolean } {
    const producing = setRules.filter(r => r.conclusion && r.conclusion.params.kind !== ConclusionType.Modifier);
    // Modifieurs triés par priorité décroissante : l'ordre d'application change le
    // résultat ((x+a)*m ≠ x*m+a), il doit donc être déterministe.
    const modifiers = setRules
      .filter(r => r.conclusion?.params.kind === ConclusionType.Modifier)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    const hits: RuleHit[] = [];
    let   amount          = 0;
    let   produced        = false;

    // Phase 1 — producing rules: highest-priority MATCHING rule wins and CONSUMES the
    // slot (break), quel que soit le montant calculé — y compris ≤ 0. C'est ce qui
    // empêche une règle de priorité inférieure de se glisser derrière une règle
    // prioritaire qui calcule 0/négatif. Le devis reste « consommé » même à 0.
    const sortedProducing = [...producing].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    for (const rule of sortedProducing) {
      // Une productrice SANS condition = catch-all : elle « matche » toujours, mais reste
      // soumise au FIRST-MATCH par priorité comme les autres. En priorité basse = règle par
      // défaut / fallback (ne tombe que si rien de plus prioritaire n'a matché) ; en priorité
      // haute = elle passe en 1re et masque le reste du groupe. Les conditions du GROUPE gatent
      // en amont (computeRecord), donc elle ne tombe que si le groupe est atteint.
      const ruleMatches = rule.conditions.length === 0
        || this.matchesAcrossLines(rule.conditions, record, ctxLines, rule.conditionMode);
      if (!ruleMatches) continue;

      const lineConds = rule.conditions.filter(c => this.isLineField(c));
      let earned: number;
      let terms: FormulaTermDetail[] = [];

      if (rule.conclusion!.aggregate === 'sum' && lineConds.length > 0) {
        // Agrégation : on applique la conclusion à CHAQUE ligne qui remplit les
        // conditions-ligne, et on somme (ex. 150 × quantity par ligne split → Σ). Repli
        // sur la ligne primaire si pas de condition-ligne (garde ci-dessus).
        let sum = 0;
        for (const line of ctxLines) {
          if (!this.evaluator.evaluateAll(lineConds, { ...record, lines: line })) continue;
          const a = this.executor.compute(rule.conclusion!, { ...record, lines: line });
          if (Number.isFinite(a)) sum += a;
        }
        earned = sum;
      } else {
        // Standard : la 1re ligne qui produit > 0, sinon la 1re ligne (cas ≤ 0 consommé).
        const line = this.findPrimaryLine(rule.conclusion!, record, ctxLines) ?? ctxLines[0];
        const detailed = this.executor.computeDetailed(rule.conclusion!, { ...record, lines: line });
        // Montant non-fini (conclusion lines.* sur un devis SANS ligne → NaN) ⇒ 0.
        earned = Number.isFinite(detailed.amount) ? detailed.amount : 0;
        terms = detailed.terms;
      }

      amount += earned;
      // `terms` only carries weight for formula rules; omit it for fixed/range/sum.
      hits.push({ ruleId: rule.id, ruleName: rule.name, amount: earned, ...(terms.length > 0 && { terms }) });
      produced = true;
      break;
    }

    // Phase 2 — modifier rules: only if the set produced a POSITIVE base (un modifieur
    // n'invente pas une commission sur une base nulle/négative).
    if (amount > 0) {
      for (const rule of modifiers) {
        if (!this.matchesAcrossLines(rule.conditions, record, ctxLines, rule.conditionMode)) continue;

        const p      = rule.conclusion!.params as ModifierParams;
        const before = amount;
        switch (p.operation) {
          case 'multiply': amount *= p.value; break;
          case 'add':      amount += p.value; break;
          case 'subtract': amount -= p.value; break;
        }
        if (amount < 0) amount = 0;

        // Record the modifier with its operation and net effect (deltas sum to the total).
        hits.push({ ruleId: rule.id, ruleName: rule.name, amount: amount - before, op: p.operation, value: p.value });
      }
    }

    if (!Number.isFinite(amount) || amount < 0) amount = 0;   // plancher 0 (jamais négatif ni NaN)
    return { amount, hits, produced };
  }

  private matchesAcrossLines(
    conditions: Condition[],
    record: RuleRecord,
    ctxLines: RuleRecord[],
    conditionMode: 'each_any_line' | 'all_same_line' = 'each_any_line',
  ): boolean {
    if (conditions.length === 0) return false;

    if (conditionMode === 'all_same_line') {
      // Every condition must hold against the SAME line. Non-line fields resolve
      // against the record regardless of the line, so evaluating the full list
      // per line is equivalent.
      return ctxLines.some(line => this.evaluator.evaluateAll(conditions, { ...record, lines: line }));
    }

    // each_any_line (default): each lines.* condition is tested independently across
    // all lines. Allows "record has a line matching A AND a line matching B" on
    // different lines.
    const checkOne = (cond: Condition): boolean => {
      const field = String((cond.params as Record<string, unknown>)['field'] ?? '');
      if (field.startsWith('lines.')) {
        return ctxLines.some(line => this.evaluator.evaluateAll([cond], { ...record, lines: line }));
      }
      return this.evaluator.evaluateAll([cond], record);
    };
    return conditions.every(checkOne);
  }

  // Une condition porte-t-elle sur une ligne (champ lines.*) ?
  private isLineField(cond: Condition): boolean {
    return String((cond.params as Record<string, unknown>)['field'] ?? '').startsWith('lines.');
  }

  // The first line that produces a non-zero amount for this conclusion.
  private findPrimaryLine(
    conclusion: Conclusion,
    record: RuleRecord,
    ctxLines: RuleRecord[],
  ): RuleRecord | undefined {
    return ctxLines.find(line => this.executor.compute(conclusion, { ...record, lines: line }) > 0);
  }
}
