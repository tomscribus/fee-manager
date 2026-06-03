import { ConclusionType, type ConclusionParams, type Conclusion, type FormulaTerm } from './rule';

export class RuleExecutor {
  compute(conclusion: Conclusion, rootItem: Record<string, unknown>): number {
    return this.computeFromParams(conclusion.params, rootItem);
  }

  private computeFromParams(params: ConclusionParams, rootItem: Record<string, unknown>): number {
    switch (params.kind) {
      case ConclusionType.Fixed:
        return params.amount;

      case ConclusionType.Formula: {
        const base = this.resolveTerm(params.base, rootItem);
        const product = params.multipliers.reduce(
          (acc, t) => acc * this.resolveTerm(t, rootItem),
          base,
        );
        return params.additions.reduce(
          (acc, t) => acc + this.resolveTerm(t, rootItem),
          product,
        );
      }

      case ConclusionType.Range: {
        const value = this.resolveAmount(params.field, rootItem);
        const bracket = params.brackets.find(b =>
          (b.min == null || value >= b.min) &&
          (b.max == null || value <  b.max),
        );
        return bracket?.amount ?? 0;
      }

      default: {
        const _exhaustive: never = params;
        throw new Error(`ConclusionType inconnu : ${JSON.stringify(_exhaustive)}`);
      }
    }
  }

  private resolveTerm(term: FormulaTerm, rootItem: Record<string, unknown>): number {
    if (term.kind === 'fixed') return term.amount;
    return this.resolveAmount(term.field, rootItem);
  }

  private resolveAmount(amountField: string, rootItem: Record<string, unknown>): number {
    const value = amountField.split('.').reduce<unknown>((current, key) => {
      if (current !== null && typeof current === 'object') {
        return (current as Record<string, unknown>)[key];
      }
      return undefined;
    }, rootItem);
    return typeof value === 'number' ? value : 0;
  }
}
