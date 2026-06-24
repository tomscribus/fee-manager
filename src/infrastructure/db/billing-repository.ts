import { eq } from "drizzle-orm";
import type { Db } from "./client";
import { billingInfo } from "./schema";

export type BillingInfo = {
  crmuserId:   number;
  idAffiliate: number;
  vatEligible: boolean;
  iban:        string | null;
  updatedAt:   string;
  updatedBy:   string | null;
};

export type UpsertBillingInput = {
  idAffiliate?: number;
  vatEligible:  boolean;
  iban?:        string | null;   // undefined ⇒ ne pas toucher à l'IBAN existant
  updatedBy?:   string | null;
};

export class BillingRepository {
  constructor(private readonly db: Db) {}

  async findAll(): Promise<BillingInfo[]> {
    return (await this.db.select().from(billingInfo)) as BillingInfo[];
  }

  async findByCrmuser(crmuserId: number): Promise<BillingInfo | null> {
    const rows = await this.db
      .select()
      .from(billingInfo)
      .where(eq(billingInfo.crmuserId, crmuserId))
      .limit(1);
    return (rows[0] as BillingInfo) ?? null;
  }

  async upsert(crmuserId: number, input: UpsertBillingInput): Promise<void> {
    const now      = new Date().toISOString();
    const ibanCols = input.iban !== undefined ? { iban: input.iban } : {};
    const cols = {
      idAffiliate: input.idAffiliate ?? 0,
      vatEligible: input.vatEligible,
      ...ibanCols,
      updatedAt:   now,
      updatedBy:   input.updatedBy ?? null,
    };
    await this.db
      .insert(billingInfo)
      .values({ crmuserId, ...cols })
      .onConflictDoUpdate({ target: billingInfo.crmuserId, set: cols });
  }
}
