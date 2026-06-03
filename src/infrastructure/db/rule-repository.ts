import { eq, asc, desc, type InferSelectModel } from 'drizzle-orm';
import type { Db } from './client';
import { rules, ruleConditions, ruleConclusions } from './schema';
import type { Rule, Condition, Conclusion } from '../../domain/rule';

export type CreateRuleInput = {
  name:            string;
  priority?:       number;
  enabled?:        boolean;
  parentRuleId?:   number | null;
  conclusionMode?: 'replace' | 'add' | 'multiply' | 'divide';
  conditions:      Omit<Condition, 'sortOrder'>[];
  conclusion:      Conclusion;
};

export type UpdateRuleInput = Partial<{
  name:           string;
  priority:       number;
  enabled:        boolean;
  parentRuleId:   number | null;
  conclusionMode: 'replace' | 'add' | 'multiply' | 'divide';
  conditions:     Omit<Condition, 'sortOrder'>[];
  conclusion:     Conclusion;
}>;

type RuleRow = InferSelectModel<typeof rules> & {
  conditions: InferSelectModel<typeof ruleConditions>[];
  conclusion: InferSelectModel<typeof ruleConclusions> | null;
};

export class RuleRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateRuleInput): Promise<Rule> {
    return this.db.transaction(async (tx) => {
      const [rule] = await tx.insert(rules).values({
        name:           input.name,
        priority:       input.priority ?? 0,
        enabled:        input.enabled ?? true,
        parentRuleId:   input.parentRuleId ?? null,
        conclusionMode: input.conclusionMode ?? 'replace',
      }).returning();

      const conditionRows = await tx.insert(ruleConditions).values(
        input.conditions.map((c, index) => ({
          ruleId:          rule.id,
          type:            c.type,
          params:          c.params,
          dataSourceId:    c.dataSourceId,
          logicalOperator: c.logicalOperator,
          sortOrder:       index,
        })),
      ).returning();

      const [conclusionRow] = await tx.insert(ruleConclusions).values({
        ruleId: rule.id,
        type:   input.conclusion.params.kind,
        params: input.conclusion.params,
      }).returning();

      return this.toRule({ ...rule, conditions: conditionRows, conclusion: conclusionRow });
    });
  }

  async update(id: number, input: UpdateRuleInput): Promise<Rule | null> {
    return this.db.transaction(async (tx) => {
      if (input.name !== undefined || input.priority !== undefined || input.enabled !== undefined || 'parentRuleId' in input || input.conclusionMode !== undefined) {
        await tx.update(rules)
          .set({
            ...(input.name            !== undefined && { name:           input.name }),
            ...(input.priority        !== undefined && { priority:       input.priority }),
            ...(input.enabled         !== undefined && { enabled:        input.enabled }),
            ...('parentRuleId' in input             && { parentRuleId:   input.parentRuleId }),
            ...(input.conclusionMode  !== undefined && { conclusionMode: input.conclusionMode }),
            updatedAt: new Date().toISOString(),
          })
          .where(eq(rules.id, id));
      }

      if (input.conditions !== undefined) {
        await tx.delete(ruleConditions).where(eq(ruleConditions.ruleId, id));
        await tx.insert(ruleConditions).values(
          input.conditions.map((c, index) => ({
            ruleId:          id,
            type:            c.type,
            params:          c.params,
            dataSourceId:    c.dataSourceId,
            logicalOperator: c.logicalOperator,
            sortOrder:       index,
          })),
        );
      }

      if (input.conclusion !== undefined) {
        await tx.delete(ruleConclusions).where(eq(ruleConclusions.ruleId, id));
        await tx.insert(ruleConclusions).values({
          ruleId: id,
          type:   input.conclusion.params.kind,
          params: input.conclusion.params,
        });
      }

      const updated = await tx.query.rules.findFirst({
        where: eq(rules.id, id),
        with: {
          conditions: { orderBy: asc(ruleConditions.sortOrder) },
          conclusion: true,
        },
      });

      return updated ? this.toRule(updated as RuleRow) : null;
    });
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db.delete(rules).where(eq(rules.id, id)).returning({ id: rules.id });
    return deleted.length > 0;
  }

  async findById(id: number): Promise<Rule | null> {
    const row = await this.db.query.rules.findFirst({
      where: eq(rules.id, id),
      with: {
        conditions: { orderBy: asc(ruleConditions.sortOrder) },
        conclusion: true,
      },
    });
    return row ? this.toRule(row as RuleRow) : null;
  }

  async findAll(): Promise<Rule[]> {
    const rows = await this.db.query.rules.findMany({
      orderBy: desc(rules.priority),
      with: {
        conditions: { orderBy: asc(ruleConditions.sortOrder) },
        conclusion: true,
      },
    });
    return rows.map((row) => this.toRule(row as RuleRow));
  }

  async findAllEnabled(): Promise<Rule[]> {
    const rows = await this.db.query.rules.findMany({
      where: eq(rules.enabled, true),
      orderBy: desc(rules.priority),
      with: {
        conditions: { orderBy: asc(ruleConditions.sortOrder) },
        conclusion: true,
      },
    });
    return rows.map((row) => this.toRule(row as RuleRow));
  }

  private toRule(row: RuleRow): Rule {
    return {
      id:             row.id,
      name:           row.name,
      priority:       row.priority,
      enabled:        row.enabled,
      parentRuleId:   row.parentRuleId ?? null,
      conclusionMode: row.conclusionMode ?? 'replace',
      conditions: row.conditions.map((c) => ({
        type:            c.type,
        params:          c.params,
        dataSourceId:    c.dataSourceId!,
        logicalOperator: c.logicalOperator,
        sortOrder:       c.sortOrder,
      })),
      conclusion: row.conclusion
        ? { params: row.conclusion.params }
        : null,
    };
  }
}
