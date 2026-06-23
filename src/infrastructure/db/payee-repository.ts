import { eq } from "drizzle-orm";
import type { Db } from "./client";
import { payeeMetadata } from "./schema";

export type PayeeMetadata = {
  crmuserId:   number;
  idAffiliate: number;
  vatEligible: boolean;
  iban:        string | null;
  updatedAt:   string;
  updatedBy:   string | null;
};

export type UpsertPayeeInput = {
  idAffiliate?: number;
  vatEligible:  boolean;
  iban?:        string | null;   // undefined ⇒ ne pas toucher à l'IBAN existant
  updatedBy?:   string | null;
};

export class PayeeRepository {
  constructor(private readonly db: Db) {}

  async findAll(): Promise<PayeeMetadata[]> {
    return (await this.db.select().from(payeeMetadata)) as PayeeMetadata[];
  }

  async findById(crmuserId: number): Promise<PayeeMetadata | null> {
    const rows = await this.db
      .select()
      .from(payeeMetadata)
      .where(eq(payeeMetadata.crmuserId, crmuserId))
      .limit(1);
    return (rows[0] as PayeeMetadata) ?? null;
  }

  async upsert(crmuserId: number, input: UpsertPayeeInput): Promise<void> {
    const now      = new Date().toISOString();
    const touchIban = input.iban !== undefined;
    const ibanCols = touchIban ? { iban: input.iban ?? null } : {};
    await this.db
      .insert(payeeMetadata)
      .values({
        crmuserId,
        idAffiliate: input.idAffiliate ?? 0,
        vatEligible: input.vatEligible,
        ...ibanCols,
        updatedAt:   now,
        updatedBy:   input.updatedBy ?? null,
      })
      .onConflictDoUpdate({
        target: payeeMetadata.crmuserId,
        set: {
          idAffiliate: input.idAffiliate ?? 0,
          vatEligible: input.vatEligible,
          ...ibanCols,
          updatedAt:   now,
          updatedBy:   input.updatedBy ?? null,
        },
      });
  }
}
