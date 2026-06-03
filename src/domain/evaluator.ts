import { ConditionType, type Condition } from './rule';

export class RuleEvaluator {
  evaluateAll(conditions: Condition[], context: Record<number, Record<string, unknown>>): boolean {
    if (conditions.length === 0) return false;

    let result = this.evaluate(conditions[0], context);
    for (let i = 1; i < conditions.length; i++) {
      const current = this.evaluate(conditions[i], context);
      result = conditions[i].logicalOperator === 'or'
        ? result || current
        : result && current;
    }
    return result;
  }

  private evaluate(condition: Condition, context: Record<number, Record<string, unknown>>): boolean {
    const subject = context[condition.dataSourceId];
    if (!subject) return false;

    const p = condition.params as Record<string, unknown>;
    const value = this.getField(subject, p['field'] as string);

    const numVal   = Number(p['value']);
    const asNumber = Number(value);

    switch (condition.type) {
      case ConditionType.FieldEq:       return String(value) === String(p['value']);
      case ConditionType.FieldNeq:      return String(value) !== String(p['value']);
      case ConditionType.FieldGt:       return !isNaN(asNumber) && !isNaN(numVal) && asNumber > numVal;
      case ConditionType.FieldGte:      return !isNaN(asNumber) && !isNaN(numVal) && asNumber >= numVal;
      case ConditionType.FieldLt:       return !isNaN(asNumber) && !isNaN(numVal) && asNumber < numVal;
      case ConditionType.FieldLte:      return !isNaN(asNumber) && !isNaN(numVal) && asNumber <= numVal;
      case ConditionType.FieldContains: return typeof value === 'string' && value.includes(p['value'] as string);
      case ConditionType.FieldIn:       return Array.isArray(p['values']) && (p['values'] as unknown[]).includes(value);
      case ConditionType.FieldExists:   return value !== undefined && value !== null;
    }
  }

  private getField(obj: Record<string, unknown>, field: string): unknown {
    return field.split('.').reduce<unknown>((current, key) => {
      if (current !== null && typeof current === 'object') {
        return (current as Record<string, unknown>)[key];
      }
      return undefined;
    }, obj);
  }
}
