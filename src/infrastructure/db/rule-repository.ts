import { eq, asc, desc, type InferSelectModel } from "drizzle-orm";
import type { Db } from "./client";
import { runAtomic } from "./atomic";
import { rules, ruleConditions, ruleConclusions } from "./schema";
import type { Rule, Condition, Conclusion } from "../../domain/rule";

export type CreateRuleInput = {
  name: string;
  priority?: number;
  enabled?: boolean;
  ruleSetId: number;
  conditionMode?: "each_any_line" | "all_same_line";
  conditions: Omit<Condition, "sortOrder">[];
  conclusion: Conclusion;
};

export type UpdateRuleInput = Partial<{
  name: string;
  priority: number;
  enabled: boolean;
  ruleSetId: number;
  conditionMode: "each_any_line" | "all_same_line";
  conditions: Omit<Condition, "sortOrder">[];
  conclusion: Conclusion;
}>;

type RuleRow = InferSelectModel<typeof rules> & {
  conditions: InferSelectModel<typeof ruleConditions>[];
  conclusion: InferSelectModel<typeof ruleConclusions> | null;
};

export class RuleRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateRuleInput): Promise<Rule> {
    const [rule] = await this.db
      .insert(rules)
      .values({
        name: input.name,
        priority: input.priority ?? 0,
        enabled: input.enabled ?? true,
        ruleSetId: input.ruleSetId,
        conditionMode: input.conditionMode ?? "each_any_line",
      })
      .returning();

    await runAtomic(this.db, (tx) => [
      tx.insert(ruleConditions).values(
        input.conditions.map((c, index) => ({
          ruleId: rule.id,
          type: c.type,
          params: c.params,
          dataSourceId: c.dataSourceId,
          sortOrder: index,
        })),
      ),
      tx.insert(ruleConclusions).values({
        ruleId: rule.id,
        type: input.conclusion.params.kind,
        params: input.conclusion.params,
      }),
    ]);

    return (await this.findById(rule.id))!;
  }

  async update(id: number, input: UpdateRuleInput): Promise<Rule | null> {
    await runAtomic(this.db, (tx) => {
      const statements: unknown[] = [];

      if (
        input.name !== undefined ||
        input.priority !== undefined ||
        input.enabled !== undefined ||
        input.ruleSetId !== undefined ||
        input.conditionMode !== undefined
      ) {
        statements.push(
          tx
            .update(rules)
            .set({
              ...(input.name !== undefined && { name: input.name }),
              ...(input.priority !== undefined && { priority: input.priority }),
              ...(input.enabled !== undefined && { enabled: input.enabled }),
              ...(input.ruleSetId !== undefined && {
                ruleSetId: input.ruleSetId,
              }),
              ...(input.conditionMode !== undefined && {
                conditionMode: input.conditionMode,
              }),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(rules.id, id)),
        );
      }

      if (input.conditions !== undefined) {
        statements.push(
          tx.delete(ruleConditions).where(eq(ruleConditions.ruleId, id)),
        );
        statements.push(
          tx.insert(ruleConditions).values(
            input.conditions.map((c, index) => ({
              ruleId: id,
              type: c.type,
              params: c.params,
              dataSourceId: c.dataSourceId,
              sortOrder: index,
            })),
          ),
        );
      }

      if (input.conclusion !== undefined) {
        statements.push(
          tx.delete(ruleConclusions).where(eq(ruleConclusions.ruleId, id)),
        );
        statements.push(
          tx.insert(ruleConclusions).values({
            ruleId: id,
            type: input.conclusion.params.kind,
            params: input.conclusion.params,
          }),
        );
      }

      return statements;
    });

    return this.findById(id);
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db
      .delete(rules)
      .where(eq(rules.id, id))
      .returning({ id: rules.id });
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
      id: row.id,
      name: row.name,
      priority: row.priority,
      enabled: row.enabled,
      ruleSetId: row.ruleSetId,
      conditionMode: row.conditionMode,
      conditions: row.conditions.map((c) => ({
        type: c.type,
        params: c.params,
        dataSourceId: c.dataSourceId ?? null,
        sortOrder: c.sortOrder,
      })),
      conclusion: row.conclusion ? { params: row.conclusion.params } : null,
    };
  }
}
