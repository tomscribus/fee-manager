import { desc } from 'drizzle-orm';
import type { Db } from './client';
import { auditLog } from './schema';

export type AuditEntryInput = {
  actorId:    number;
  actorName:  string;
  actorRole:  string;
  method:     string;
  path:       string;
  entityType: string | null;
  entityId:   number | null;
  status:     number;
  payload:    unknown;
};

export type AuditEntry = typeof auditLog.$inferSelect;

export class AuditRepository {
  constructor(private readonly db: Db) {}

  async insert(entry: AuditEntryInput): Promise<void> {
    await this.db.insert(auditLog).values(entry);
  }

  async findRecent(limit = 200): Promise<AuditEntry[]> {
    return this.db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(limit);
  }
}
