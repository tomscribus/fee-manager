import { eq } from 'drizzle-orm';
import type { Db } from './client';
import { companyAccount, type CompanyAccountKey } from './schema';
import type { SepaDebtor } from '../../application/sepa';

export type CompanyAccountRow = SepaDebtor & {
  key: CompanyAccountKey;
  updatedAt: string;
  updatedBy: string | null;
};

// Les DEUX entités payeuses : 'internal' paie les commerciaux internes, 'affiliate' les affiliés.
export const COMPANY_KEYS: CompanyAccountKey[] = ['internal', 'affiliate'];

export const COMPANY_LABELS: Record<CompanyAccountKey, string> = {
  internal:  'Entité interne',
  affiliate: 'Entité affiliés',
};

export class CompanyAccountRepository {
  constructor(private readonly db: Db) {}

  async get(key: CompanyAccountKey): Promise<CompanyAccountRow | null> {
    const [row] = await this.db.select().from(companyAccount).where(eq(companyAccount.key, key)).limit(1);
    return row ? { ...row } : null;
  }

  async findAll(): Promise<CompanyAccountRow[]> {
    return (await this.db.select().from(companyAccount)).map(r => ({ ...r }));
  }

  async upsert(key: CompanyAccountKey, v: SepaDebtor, updatedBy: string | null): Promise<void> {
    const values = { ...v, updatedBy, updatedAt: new Date().toISOString() };
    await this.db
      .insert(companyAccount)
      .values({ key, ...values })
      .onConflictDoUpdate({ target: companyAccount.key, set: values });
  }
}
