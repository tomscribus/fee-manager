import { eq, and, asc, desc, sql, type SQL, type InferSelectModel } from "drizzle-orm";
import type { Db } from "./client";
import { runAtomic } from "./atomic";
import { rules, ruleConditions, ruleConclusions, ruleVersions, type RuleVersionSnapshot } from "./schema";
import type { Rule, Condition, Conclusion } from "../../domain/rule";

export type RuleVersion = InferSelectModel<typeof ruleVersions>;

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

    // Fige la version 1 (snapshot immuable) et la marque comme version courante.
    await this.snapshotVersion((await this.findById(rule.id))!);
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

    // Une nouvelle version est figée dès qu'un champ de DÉFINITION change (nom,
    // priorité, mode, groupe, conditions, conclusion). Un simple toggle `enabled`
    // ne crée pas de version (ce n'est pas un changement de définition).
    const definitionChanged =
      input.name !== undefined || input.priority !== undefined ||
      input.conditionMode !== undefined || input.ruleSetId !== undefined ||
      input.conditions !== undefined || input.conclusion !== undefined;
    const updated = await this.findById(id);
    if (updated && definitionChanged) await this.snapshotVersion(updated);
    return this.findById(id);
  }

  // Archive (retire du moteur, conserve pour l'historique) / restaure.
  async archive(id: number): Promise<boolean> {
    const [r] = await this.db.update(rules).set({ archived: true }).where(eq(rules.id, id)).returning({ id: rules.id });
    return !!r;
  }
  async restore(id: number): Promise<boolean> {
    const [r] = await this.db.update(rules).set({ archived: false }).where(eq(rules.id, id)).returning({ id: rules.id });
    return !!r;
  }

  async getVersion(versionId: number): Promise<RuleVersion | null> {
    const row = await this.db.query.ruleVersions.findFirst({ where: eq(ruleVersions.id, versionId) });
    return row ?? null;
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
    return this.findWhere(undefined);
  }

  // Règles non archivées (la liste vivante). Les archivées sont consultées à part.
  async findActive(): Promise<Rule[]> {
    return this.findWhere(eq(rules.archived, false));
  }

  async findArchived(): Promise<Rule[]> {
    return this.findWhere(eq(rules.archived, true));
  }

  // Pour le moteur : activées ET non archivées.
  async findAllEnabled(): Promise<Rule[]> {
    return this.findWhere(and(eq(rules.enabled, true), eq(rules.archived, false)));
  }

  private async findWhere(where: SQL | undefined): Promise<Rule[]> {
    const rows = await this.db.query.rules.findMany({
      where,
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
      archived: row.archived,
      currentVersionId: row.currentVersionId ?? null,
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

  private snapshotOf(rule: Rule): RuleVersionSnapshot {
    return {
      name: rule.name,
      priority: rule.priority,
      conditionMode: rule.conditionMode,
      ruleSetId: rule.ruleSetId,
      conditions: rule.conditions.map((c) => ({ type: c.type, params: c.params })),
      conclusion: rule.conclusion ? { params: rule.conclusion.params } : null,
    };
  }

  // Insère un snapshot immuable (version = max+1 pour cette règle) et le pointe
  // comme version courante de la règle.
  async snapshotVersion(rule: Rule): Promise<void> {
    const [{ v } = { v: 0 }] = await this.db
      .select({ v: sql<number>`coalesce(max(${ruleVersions.version}), 0)` })
      .from(ruleVersions)
      .where(eq(ruleVersions.ruleId, rule.id));
    const [ver] = await this.db
      .insert(ruleVersions)
      .values({ ruleId: rule.id, version: v + 1, snapshot: this.snapshotOf(rule) })
      .returning();
    await this.db.update(rules).set({ currentVersionId: ver.id }).where(eq(rules.id, rule.id));
  }
}
