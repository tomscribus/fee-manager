import { eq, and, asc, type InferSelectModel } from "drizzle-orm";
import type { Db } from "./client";
import { runAtomic } from "./atomic";
import { deleteById, pickDefined } from "./repo-helpers";
import { ruleSets, ruleSetConditions } from "./schema";
import type { RuleSet, Condition } from "../../domain/rule";

export type CreateRuleSetInput = {
  name: string;
  enabled?: boolean;
  mode?: "cumulative" | "exclusive";
  priority?: number;
  dataSourceId?: number | null;
  conditions: Omit<Condition, "sortOrder">[];
};

export type UpdateRuleSetInput = Partial<{
  name: string;
  enabled: boolean;
  mode: "cumulative" | "exclusive";
  priority: number;
  dataSourceId: number | null;
  conditions: Omit<Condition, "sortOrder">[];
}>;

type RuleSetRow = InferSelectModel<typeof ruleSets> & {
  conditions: InferSelectModel<typeof ruleSetConditions>[];
};

export class RuleSetRepository {
  constructor(private readonly db: Db) {}

  async create(input: CreateRuleSetInput): Promise<RuleSet> {
    const [ruleSet] = await this.db
      .insert(ruleSets)
      .values({
        name: input.name,
        enabled: input.enabled ?? true,
        mode: input.mode ?? "cumulative",
        priority: input.priority ?? 0,
        dataSourceId: input.dataSourceId ?? null,
      })
      .returning();

    if (input.conditions.length > 0) {
      await this.db.insert(ruleSetConditions).values(
        input.conditions.map((c, i) => ({
          ruleSetId: ruleSet.id,
          type: c.type,
          params: c.params,
          dataSourceId: c.dataSourceId,
          sortOrder: i,
        })),
      );
    }

    return (await this.findById(ruleSet.id))!;
  }

  async update(id: number, input: UpdateRuleSetInput): Promise<RuleSet | null> {
    await runAtomic(this.db, (tx) => {
      const statements: unknown[] = [];

      if (
        input.name !== undefined ||
        input.enabled !== undefined ||
        input.mode !== undefined ||
        input.priority !== undefined ||
        input.dataSourceId !== undefined
      ) {
        statements.push(
          tx
            .update(ruleSets)
            .set({
              ...pickDefined(input, ['name', 'enabled', 'mode', 'priority', 'dataSourceId']),
              updatedAt: new Date().toISOString(),
            })
            .where(eq(ruleSets.id, id)),
        );
      }

      if (input.conditions !== undefined) {
        statements.push(
          tx
            .delete(ruleSetConditions)
            .where(eq(ruleSetConditions.ruleSetId, id)),
        );
        if (input.conditions.length > 0) {
          statements.push(
            tx.insert(ruleSetConditions).values(
              input.conditions.map((c, i) => ({
                ruleSetId: id,
                type: c.type,
                params: c.params,
                dataSourceId: c.dataSourceId,
                sortOrder: i,
              })),
            ),
          );
        }
      }

      return statements;
    });

    return this.findById(id);
  }

  async delete(id: number): Promise<boolean> {
    return deleteById(this.db, ruleSets, ruleSets.id, id);
  }

  async findById(id: number): Promise<RuleSet | null> {
    const row = await this.db.query.ruleSets.findFirst({
      where: eq(ruleSets.id, id),
      with: { conditions: { orderBy: asc(ruleSetConditions.sortOrder) } },
    });
    return row ? this.toRuleSet(row as RuleSetRow) : null;
  }

  async findAll(): Promise<RuleSet[]> {
    const rows = await this.db.query.ruleSets.findMany({
      with: { conditions: { orderBy: asc(ruleSetConditions.sortOrder) } },
    });
    return rows.map((r) => this.toRuleSet(r as RuleSetRow));
  }

  async findAllEnabledByDataSource(dataSourceId: number): Promise<RuleSet[]> {
    const rows = await this.db.query.ruleSets.findMany({
      where: and(
        eq(ruleSets.enabled, true),
        eq(ruleSets.dataSourceId, dataSourceId),
      ),
      with: { conditions: { orderBy: asc(ruleSetConditions.sortOrder) } },
    });
    return rows.map((r) => this.toRuleSet(r as RuleSetRow));
  }

  private toRuleSet(row: RuleSetRow): RuleSet {
    return {
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      mode: row.mode,
      priority: row.priority,
      dataSourceId: row.dataSourceId,
      conditions: row.conditions.map((c) => ({
        type: c.type,
        params: c.params,
        dataSourceId: c.dataSourceId,
        sortOrder: c.sortOrder,
      })),
    };
  }
}
