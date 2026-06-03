import { eq, inArray, and } from 'drizzle-orm';
import type { Db } from './client';
import { commissionStatements, feeItems } from './schema';

export type StatementStatus = 'draft' | 'submitted' | 'validated' | 'paid';

export type FeeItemInput = {
  type: 'rule_commission' | 'manual';
  label: string;
  dealProjectId?: number;
  dealName?: string;
  amount: number;
};

export type Statement = typeof commissionStatements.$inferSelect;
export type FeeItem   = typeof feeItems.$inferSelect;

export type StatementWithItems = Statement & { items: FeeItem[] };

export class StatementRepository {
  constructor(private readonly db: Db) {}

  async findByCommercialId(commercialId: number): Promise<StatementWithItems[]> {
    const rows = await this.db.select().from(commissionStatements)
      .where(eq(commissionStatements.commercialId, commercialId));
    const ids = rows.map(r => r.id);
    if (ids.length === 0) return [];
    const items = await this.db.select().from(feeItems).where(inArray(feeItems.statementId, ids));
    return rows.map(s => ({ ...s, items: items.filter(i => i.statementId === s.id) }));
  }

  async findAll(): Promise<StatementWithItems[]> {
    const rows = await this.db.select().from(commissionStatements);
    const ids = rows.map(r => r.id);
    if (ids.length === 0) return [];
    const items = await this.db.select().from(feeItems).where(inArray(feeItems.statementId, ids));
    return rows.map(s => ({
      ...s,
      items: items.filter(i => i.statementId === s.id),
    }));
  }

  async findById(id: number): Promise<StatementWithItems | null> {
    const [row] = await this.db.select().from(commissionStatements).where(eq(commissionStatements.id, id));
    if (!row) return null;
    const items = await this.db.select().from(feeItems).where(eq(feeItems.statementId, id));
    return { ...row, items };
  }

  async findActiveDraft(commercialId: number): Promise<StatementWithItems | null> {
    const rows = await this.db.select().from(commissionStatements)
      .where(and(
        eq(commissionStatements.commercialId, commercialId),
        inArray(commissionStatements.status, ['draft', 'submitted']),
      ))
      .limit(1);
    if (!rows[0]) return null;
    const items = await this.db.select().from(feeItems).where(eq(feeItems.statementId, rows[0].id));
    return { ...rows[0], items };
  }

  async createHeader(commercialId: number, commercialName: string): Promise<Statement> {
    const [row] = await this.db
      .insert(commissionStatements)
      .values({ commercialId, commercialName, total: 0 })
      .returning();
    return row;
  }

  async replaceItems(statementId: number, items: FeeItemInput[]): Promise<void> {
    await this.db.delete(feeItems).where(eq(feeItems.statementId, statementId));
    const total = items.reduce((s, i) => s + i.amount, 0);
    if (items.length > 0) {
      await this.db.insert(feeItems).values(items.map(i => ({
        statementId,
        type:          i.type,
        label:         i.label,
        dealProjectId: i.dealProjectId ?? null,
        dealName:      i.dealName ?? null,
        amount:        i.amount,
      })));
    }
    await this.db.update(commissionStatements).set({ total }).where(eq(commissionStatements.id, statementId));
  }

  async getAccountedProjectIds(commercialId: number): Promise<Set<number>> {
    const rows = await this.db
      .select({ dealProjectId: feeItems.dealProjectId })
      .from(feeItems)
      .innerJoin(commissionStatements, eq(feeItems.statementId, commissionStatements.id))
      .where(and(
        eq(commissionStatements.commercialId, commercialId),
        inArray(commissionStatements.status, ['validated', 'paid']),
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
      createdItems = await this.db
        .insert(feeItems)
        .values(items.map(i => ({
          statementId:   statement.id,
          type:          i.type,
          label:         i.label,
          dealProjectId: i.dealProjectId ?? null,
          dealName:      i.dealName ?? null,
          amount:        i.amount,
        })))
        .returning();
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
    const [item] = await this.db
      .insert(feeItems)
      .values({
        statementId,
        type:          input.type,
        label:         input.label,
        dealProjectId: input.dealProjectId ?? null,
        dealName:      input.dealName ?? null,
        amount:        input.amount,
      })
      .returning();

    const total = await this.db
      .select({ amount: feeItems.amount })
      .from(feeItems)
      .where(eq(feeItems.statementId, statementId));

    await this.db
      .update(commissionStatements)
      .set({ total: total.reduce((s, r) => s + r.amount, 0) })
      .where(eq(commissionStatements.id, statementId));

    return item;
  }

  async deleteFeeItem(statementId: number, itemId: number): Promise<boolean> {
    const deleted = await this.db
      .delete(feeItems)
      .where(eq(feeItems.id, itemId))
      .returning({ id: feeItems.id });

    if (deleted.length === 0) return false;

    const remaining = await this.db
      .select({ amount: feeItems.amount })
      .from(feeItems)
      .where(eq(feeItems.statementId, statementId));

    await this.db
      .update(commissionStatements)
      .set({ total: remaining.reduce((s, r) => s + r.amount, 0) })
      .where(eq(commissionStatements.id, statementId));

    return true;
  }

  async delete(id: number): Promise<boolean> {
    const deleted = await this.db
      .delete(commissionStatements)
      .where(eq(commissionStatements.id, id))
      .returning({ id: commissionStatements.id });
    return deleted.length > 0;
  }
}
