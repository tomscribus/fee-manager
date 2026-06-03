import {
  ConclusionType,
  type ConclusionParams,
  type Conclusion,
  type FormulaTerm,
  type RangeBracket,
} from "./rule";
import { getField } from "./field-resolver";

export class RuleExecutor {
  compute(conclusion: Conclusion, rootItem: Record<string, unknown>): number {
    return this.computeFromParams(conclusion.params, rootItem);
  }

  private computeFromParams(
    params: ConclusionParams,
    rootItem: Record<string, unknown>,
  ): number {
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

      case ConclusionType.Range:
        return this.bracketAmount(
          params.brackets,
          this.resolveAmount(params.field, rootItem),
        );

      case ConclusionType.Modifier:
        throw new Error(
          "Modifier conclusions are applied by the engine, not computed",
        );

      default: {
        const _exhaustive: never = params;
        throw new Error(
          `ConclusionType inconnu : ${JSON.stringify(_exhaustive)}`,
        );
      }
    }
  }

  private resolveTerm(
    term: FormulaTerm,
    rootItem: Record<string, unknown>,
  ): number {
    switch (term.kind) {
      case "fixed":
        return term.amount;
      case "field":
        return this.resolveAmount(term.field, rootItem);
      case "range":
        // Bracket lookup used as a formula term, e.g. `surface × grid(price_per_m2)`.
        return this.bracketAmount(
          term.brackets,
          this.resolveAmount(term.field, rootItem),
        );
    }
  }

  // First bracket whose [min, max) range contains `value`; 0 if none match.
  // Shared by the Range conclusion and the `range` formula term.
  private bracketAmount(brackets: RangeBracket[], value: number): number {
    const bracket = brackets.find(
      (b) =>
        (b.min == null || value >= b.min) && (b.max == null || value < b.max),
    );
    return bracket?.amount ?? 0;
  }

  private resolveAmount(
    amountField: string,
    rootItem: Record<string, unknown>,
  ): number {
    const value = getField(rootItem, amountField);
    return typeof value === "number" ? value : 0;
  }
}
