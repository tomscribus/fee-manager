import { ConditionType, type Condition } from "./rule";
import { getField } from "./field-resolver";

export class RuleEvaluator {
  // Conditions are joined with AND only (the OR operator was removed: it was
  // unused and ambiguous without precedence). An empty list never matches.
  evaluateAll(
    conditions: Condition[],
    context: Record<string, unknown>,
  ): boolean {
    if (conditions.length === 0) return false;
    return conditions.every((c) => this.evaluate(c, context));
  }

  private equals(
    value: unknown,
    expected: string | number | boolean | null,
  ): boolean {
    if (expected === null) return value == null;
    if (typeof expected === "boolean") return value === expected;
    if (typeof expected === "number") return Number(value) === expected;
    return String(value) === expected;
  }

  private evaluate(
    condition: Condition,
    context: Record<string, unknown>,
  ): boolean {
    const p = condition.params as Record<string, unknown>;
    const value = getField(context, p["field"] as string);

    const numVal = Number(p["value"]);
    const asNumber = Number(value);

    switch (condition.type) {
      case ConditionType.FieldEq:
        return this.equals(
          value,
          p["value"] as string | number | boolean | null,
        );
      case ConditionType.FieldNeq:
        return !this.equals(
          value,
          p["value"] as string | number | boolean | null,
        );
      case ConditionType.FieldGt:
        return !isNaN(asNumber) && !isNaN(numVal) && asNumber > numVal;
      case ConditionType.FieldGte:
        return !isNaN(asNumber) && !isNaN(numVal) && asNumber >= numVal;
      case ConditionType.FieldLt:
        return !isNaN(asNumber) && !isNaN(numVal) && asNumber < numVal;
      case ConditionType.FieldLte:
        return !isNaN(asNumber) && !isNaN(numVal) && asNumber <= numVal;
      case ConditionType.FieldContains:
        return (
          typeof value === "string" && value.includes(p["value"] as string)
        );
      case ConditionType.FieldIn:
        return (
          Array.isArray(p["values"]) &&
          (p["values"] as unknown[]).includes(value)
        );
      case ConditionType.FieldExists:
        return value !== undefined && value !== null;
    }
  }
}
