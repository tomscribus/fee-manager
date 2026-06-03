import { eq, inArray, and, sql, type SQL } from 'drizzle-orm';
import type { Db } from './client';
import { runAtomic } from './atomic';
import { commissionStatements, feeItems, type RulesDetailEntry } from './schema';

export type StatementStatus = 'draft' | 'submitted' | 'validated' | 'paid';

export type FeeItemInput = {
  type: 'rule_commission' | 'manual';
  label: string;
  dealProjectId?: number;
  dealName?: string;
  amount: number;
  rulesDetail?: RulesDetailEntry[];
  quoteRef?: string;
  quoteDate?: string;
  contactId?: number;
  contactName?: string;
  categories?: string[];
};

export type Statement = typeof commissionStatements.$inferSelect;
export type FeeItem   = typeof feeItems.$inferSelect;

export type StatementWithItems = Statement & { items: FeeItem[] };
export type StatementSummary  = Statement & { items: FeeItem[]; itemCount: number; categories: string[] };

// leftJoin yields one row per (statement, item); the item is null when a
// statement has none. Keep the non-null items.
function collectItems(rows: { item: FeeItem | null }[]): FeeItem[] {
  return rows.flatMap(r => (r.item ? [r.item] : []));
}

export class StatementRepository {
  constructor(private readonly db: Db) {}

  async findByCommercialId(commercialId: number): Promise<StatementWithItems[]> {
    const rows = await this.db
      .select({ statement: commissionStatements, item: feeItems })
      .from(commissionStatements)
      .leftJoin(feeItems, eq(feeItems.statementId, commissionStatements.id))
      .where(eq(commissionStatements.commercialId, commercialId));

    const map = new Map<number, StatementWithItems>();
    for (const { statement, item } of rows) {
      if (!map.has(statement.id)) map.set(statement.id, { ...statement, items: [] });
      if (item) map.get(statement.id)!.items.push(item);
    }
    return [...map.values()];
  }

  async findAll(): Promise<StatementSummary[]> {
    const [rows, catRows] = await Promise.all([
      this.db
        .select({
          id:             commissionStatements.id,
          commercialId:   commissionStatements.commercialId,
          commercialName: commissionStatements.commercialName,
          status:         commissionStatements.status,
          invoicePath:    commissionStatements.invoicePath,
          total:          commissionStatements.total,
          createdAt:      commissionStatements.createdAt,
          itemCount:      sql<number>`count(${feeItems.id})`.as('item_count'),
        })
        .from(commissionStatements)
        .leftJoin(feeItems, eq(feeItems.statementId, commissionStatements.id))
        .groupBy(commissionStatements.id),
      this.db
        .select({ statementId: feeItems.statementId, categories: feeItems.categories })
        .from(feeItems),
    ]);

    const catMap = new Map<number, Set<string>>();
    for (const row of catRows) {
      if (!catMap.has(row.statementId)) catMap.set(row.statementId, new Set());
      for (const cat of row.categories ?? []) catMap.get(row.statementId)!.add(cat);
    }

    return rows.map(r => ({ ...r, items: [], categories: [...(catMap.get(r.id) ?? [])] }));
  }

  async findById(id: number): Promise<StatementWithItems | null> {
    return this.loadOneWithItems(eq(commissionStatements.id, id));
  }

  async findActiveDraft(commercialId: number): Promise<StatementWithItems | null> {
    return this.loadOneWithItems(and(
      eq(commissionStatements.commercialId, commercialId),
      inArray(commissionStatements.status, ['draft', 'submitted']),
    )!);
  }

  // Loads a single statement with its fee items (one row per item via leftJoin).
  private async loadOneWithItems(where: SQL): Promise<StatementWithItems | null> {
    const rows = await this.db
      .select({ statement: commissionStatements, item: feeItems })
      .from(commissionStatements)
      .leftJoin(feeItems, eq(feeItems.statementId, commissionStatements.id))
      .where(where);

    if (rows.length === 0) return null;
    return { ...rows[0].statement, items: collectItems(rows) };
  }

  async createHeader(commercialId: number, commercialName: string): Promise<Statement> {
    const [row] = await this.db
      .insert(commissionStatements)
      .values({ commercialId, commercialName, total: 0 })
      .returning();
    return row;
  }

  async submit(statementId: number, items: FeeItemInput[]): Promise<StatementWithItems> {
    const total = items.reduce((s, i) => s + i.amount, 0);

    // Replace items and flip status atomically: a partial failure must not leave
    // a half-written / wrongly-totalled statement.
    await runAtomic(this.db, (tx) => [
      tx.delete(feeItems).where(eq(feeItems.statementId, statementId)),
      ...this.feeItemInsertStatements(tx, statementId, items),
      tx.update(commissionStatements)
        .set({ total, status: 'submitted' as StatementStatus })
        .where(eq(commissionStatements.id, statementId)),
    ]);

    return (await this.findById(statementId))!;
  }

  // Projects already claimed on a non-draft statement (submitted/validated/paid)
  // — excluded from the live draft so a deal is never put on two statements.
  async getAccountedProjectIds(commercialId: number): Promise<Set<number>> {
    const rows = await this.db
      .select({ dealProjectId: feeItems.dealProjectId })
      .from(feeItems)
      .innerJoin(commissionStatements, eq(feeItems.statementId, commissionStatements.id))
      .where(and(
        eq(commissionStatements.commercialId, commercialId),
        inArray(commissionStatements.status, ['submitted', 'validated', 'paid']),
      ));
    return new Set(rows.map(r => r.dealProjectId).filter((id): id is number => id !== null));
  }

  async create(
    commercialId: number,
    commercialName: string,
    items: FeeItemInput[],
  ): Promise<StatementWithItems> {
    const total = items.reduce((s, i) => s + i.amount, 0);

    const [statement] = await this.db
      .insert(commissionStatements)
      .values({ commercialId, commercialName, total })
      .returning();

    let createdItems: FeeItem[] = [];
    if (items.length > 0) {
      createdItems = await this.insertFeeItemsChunked(this.db, statement.id, items);
    }

    return { ...statement, items: createdItems };
  }

  async updateStatus(id: number, status: StatementStatus): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({ status })
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  async updateInvoicePath(id: number, invoicePath: string): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({ invoicePath })
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  async addFeeItem(statementId: number, input: FeeItemInput): Promise<FeeItem> {
    const [item] = await this.db.insert(feeItems).values(this.toRow(statementId, input)).returning();
    await this.recalcTotal(statementId);
    return item;
  }

  async deleteFeeItem(statementId: number, itemId: number): Promise<boolean> {
    const deleted = await this.db.delete(feeItems).where(eq(feeItems.id, itemId)).returning({ id: feeItems.id });
    if (deleted.length === 0) return false;
    await this.recalcTotal(statementId);
    return true;
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  // D1 caps SQL variables at 100 per statement; toRow produces 12 columns → max 8 rows per INSERT.
  private static readonly CHUNK_SIZE = Math.floor(100 / 12);

  private async insertFeeItemsChunked(db: Db, statementId: number, items: FeeItemInput[]): Promise<FeeItem[]> {
    const rows   = items.map(i => this.toRow(statementId, i));
    const result: FeeItem[] = [];
    for (let i = 0; i < rows.length; i += StatementRepository.CHUNK_SIZE) {
      const inserted = await db.insert(feeItems).values(rows.slice(i, i + StatementRepository.CHUNK_SIZE)).returning();
      result.push(...inserted);
    }
    return result;
  }

  // Build-only variant (no await) for inclusion in an atomic batch/transaction.
  private feeItemInsertStatements(db: Db, statementId: number, items: FeeItemInput[]): unknown[] {
    const rows = items.map(i => this.toRow(statementId, i));
    const statements: unknown[] = [];
    for (let i = 0; i < rows.length; i += StatementRepository.CHUNK_SIZE) {
      statements.push(db.insert(feeItems).values(rows.slice(i, i + StatementRepository.CHUNK_SIZE)));
    }
    return statements;
  }

  private toRow(statementId: number, i: FeeItemInput) {
    return {
      statementId,
      type:          i.type,
      label:         i.label,
      dealProjectId: i.dealProjectId ?? null,
      dealName:      i.dealName ?? null,
      amount:        i.amount,
      rulesDetail:   i.rulesDetail ?? null,
      quoteRef:      i.quoteRef ?? null,
      quoteDate:     i.quoteDate ?? null,
      contactId:     i.contactId ?? null,
      contactName:   i.contactName ?? null,
      categories:    i.categories ?? null,
    };
  }

  private async recalcTotal(statementId: number): Promise<void> {
    await this.db
      .update(commissionStatements)
      .set({ total: sql<number>`(select coalesce(sum(${feeItems.amount}), 0) from ${feeItems} where ${feeItems.statementId} = ${statementId})` })
      .where(eq(commissionStatements.id, statementId));
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db
      .delete(commissionStatements)
      .where(eq(commissionStatements.id, id))
      .returning({ id: commissionStatements.id });
    return deleted.length > 0;
  }
}
