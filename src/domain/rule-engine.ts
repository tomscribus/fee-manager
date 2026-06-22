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
 * RuleOutcome per record that produces a positive amount. Pure (no I/O) and
 * domain-agnostic — it knows nothing about commissions, estimates or CRM fields.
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

    const hits: RuleHit[] = [];
    let   total           = 0;

    for (const ruleSet of ruleSets) {
      if (ruleSet.conditions.length > 0 &&
          !this.matchesAcrossLines(ruleSet.conditions, record, ctxLines, 'each_any_line')) continue;

      const set = this.computeRuleSet(rulesBySetId.get(ruleSet.id) ?? [], record, ctxLines);
      total += set.amount;
      hits.push(...set.hits);
    }

    if (total <= 0) return null;
    return { data: record, amount: total, rules: hits };
  }

  // One rule set against one record: phase 1 picks the highest-priority matching
  // producing rule (first-match), phase 2 applies every matching modifier.
  private computeRuleSet(
    setRules: Rule[],
    record: RuleRecord,
    ctxLines: RuleRecord[],
  ): { amount: number; hits: RuleHit[] } {
    const producing = setRules.filter(r => r.conclusion && r.conclusion.params.kind !== ConclusionType.Modifier);
    // Modifieurs triés par priorité décroissante : l'ordre d'application change le
    // résultat ((x+a)*m ≠ x*m+a), il doit donc être déterministe.
    const modifiers = setRules
      .filter(r => r.conclusion?.params.kind === ConclusionType.Modifier)
      .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

    const hits: RuleHit[] = [];
    let   amount          = 0;

    // Phase 1 — producing rules: highest-priority matching rule wins, rest skipped.
    const sortedProducing = [...producing].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
    for (const rule of sortedProducing) {
      if (!this.matchesAcrossLines(rule.conditions, record, ctxLines, rule.conditionMode)) continue;
      const matchingLine = this.findPrimaryLine(rule.conclusion!, record, ctxLines);
      if (!matchingLine) continue;

      const { amount: earned, terms } = this.executor.computeDetailed(rule.conclusion!, { ...record, lines: matchingLine });
      amount += earned;
      // `terms` only carries weight for formula rules; omit it for fixed/range.
      hits.push({ ruleId: rule.id, ruleName: rule.name, amount: earned, ...(terms.length > 0 && { terms }) });
      break;
    }

    // Phase 2 — modifier rules: only if the set produced an amount.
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

    return { amount, hits };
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

  // The first line that produces a non-zero amount for this conclusion.
  private findPrimaryLine(
    conclusion: Conclusion,
    record: RuleRecord,
    ctxLines: RuleRecord[],
  ): RuleRecord | undefined {
    return ctxLines.find(line => this.executor.compute(conclusion, { ...record, lines: line }) > 0);
  }
}
