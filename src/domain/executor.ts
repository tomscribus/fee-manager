import {
  ConclusionType,
  type ConclusionParams,
  type Conclusion,
  type FormulaTerm,
  type RangeBracket,
} from "./rule";
import { getField } from "./field-resolver";

// Détail GÉNÉRIQUE d'un terme résolu d'une formule (aucune connaissance métier) :
// permet de rendre le calcul lisible (« 60 × 16 = 960 »). value = la valeur
// numérique réellement utilisée (champ résolu, ou montant de tranche d'un `range`).
export type FormulaTermDetail = {
  role:   "base" | "multiplier" | "addition";
  kind:   "fixed" | "field" | "range";
  field?: string;
  value:  number;
};

export class RuleExecutor {
  compute(conclusion: Conclusion, rootItem: Record<string, unknown>): number {
    return this.computeDetailed(conclusion, rootItem).amount;
  }

  // Comme compute(), mais renvoie aussi le détail des termes de la formule.
  computeDetailed(
    conclusion: Conclusion,
    rootItem: Record<string, unknown>,
  ): { amount: number; terms: FormulaTermDetail[] } {
    return this.computeFromParams(conclusion.params, rootItem);
  }

  private computeFromParams(
    params: ConclusionParams,
    rootItem: Record<string, unknown>,
  ): { amount: number; terms: FormulaTermDetail[] } {
    switch (params.kind) {
      case ConclusionType.Fixed:
        return { amount: params.amount, terms: [] };

      case ConclusionType.Formula: {
        const terms: FormulaTermDetail[] = [];
        const baseVal = this.resolveTerm(params.base, rootItem);
        terms.push(this.termDetail("base", params.base, baseVal));

        let product = baseVal;
        for (const t of params.multipliers) {
          const v = this.resolveTerm(t, rootItem);
          terms.push(this.termDetail("multiplier", t, v));
          product *= v;
        }

        let amount = product;
        for (const t of params.additions) {
          const v = this.resolveTerm(t, rootItem);
          terms.push(this.termDetail("addition", t, v));
          amount += v;
        }
        return { amount, terms };
      }

      case ConclusionType.Range:
        return {
          amount: this.bracketAmount(
            params.brackets,
            this.resolveAmount(params.field, rootItem),
          ),
          terms: [],
        };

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

  private termDetail(
    role: FormulaTermDetail["role"],
    term: FormulaTerm,
    value: number,
  ): FormulaTermDetail {
    return {
      role,
      kind:  term.kind,
      field: term.kind === "fixed" ? undefined : term.field,
      value,
    };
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
    // Coerce comme l'évaluateur (Number(value)) : le feed CRM sérialise des nombres en
    // string ("60"). Un typeof strict renvoyait 0 → la règle MATCHAIT (l'évaluateur coerce
    // déjà) mais calculait 0 → commission nulle « consommée » en silence. NaN/non-nombre → 0.
    const n = Number(getField(rootItem, amountField));
    return Number.isFinite(n) ? n : 0;
  }
}
