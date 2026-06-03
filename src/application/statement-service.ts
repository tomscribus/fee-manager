import type { StatementRepository, StatementWithItems, FeeItemInput } from '../infrastructure/db/statement-repository';
import type { DataSourceRepository } from '../infrastructure/db/data-source-repository';
import type { CommissionEngine } from './commission-engine';
import type { Identity } from '../middleware/auth';

// CRM dates can be the MySQL zero-date ('0000-00-00…') on old records, which
// renders as "Invalid Date" in the UI — treat those (and non-strings) as absent.
function cleanDate(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' && !v.startsWith('0000-00-00') ? v : undefined;
}

export class StatementService {
  constructor(
    private readonly statementRepo:  StatementRepository,
    private readonly dataSourceRepo: DataSourceRepository,
    private readonly engine:         CommissionEngine,
  ) {}

  // Picks the data source whose roleFilter serves this role, and derives the CRM
  // feed entity id from the authenticated identity's claims (never a free param).
  private async resolveFeed(role: string, claims: Record<string, unknown>): Promise<{ url: string; dataSourceId: number } | null> {
    const sources = await this.dataSourceRepo.findAll();
    const source  = sources.find(s => s.roleFilters.some(f => f.role === role));
    if (!source) return null;
    const filter   = source.roleFilters.find(f => f.role === role)!;
    const entityId = Number(claims[filter.jwtClaim] ?? 0);
    // Never query the CRM with a 0/invalid id (the `?created_by=`/`?affiliate_id=`
    // filter would be dropped and could return everyone's estimates).
    if (!Number.isInteger(entityId) || entityId <= 0) return null;
    const url = new URL(source.url);
    url.searchParams.set(filter.urlParam, String(entityId));
    url.searchParams.set('per_page', '200');
    return { url: url.toString(), dataSourceId: source.id };
  }

  private async computeLiveItems(userId: number, role: string, claims: Record<string, unknown>): Promise<FeeItemInput[]> {
    const [accountedIds, feed] = await Promise.all([
      this.statementRepo.getAccountedProjectIds(userId),
      this.resolveFeed(role, claims),
    ]);
    if (!feed) return [];
    const items = await this.engine.run(feed.url, feed.dataSourceId);
    return items
      .filter(item => {
        const estimateId = item.data['id'] as number | undefined;
        return item.amount > 0 && (estimateId == null || !accountedIds.has(estimateId));
      })
      .map(item => {
        const estimateId   = item.data['id'] as number | undefined;
        const estimateName = String(item.data['name'] ?? item.data['id'] ?? '');
        return {
          type:          'rule_commission' as const,
          label:         estimateName || `Devis #${estimateId}`,
          dealProjectId: estimateId,
          dealName:      estimateName,
          amount:        item.amount,
          rulesDetail:   item.rules,
          quoteRef:      (item.data['quote_ref'] as string | undefined) ?? undefined,
          quoteDate:     cleanDate(item.data['quote_date']),
          contactId:     (item.data['contact_id'] as number | undefined) ?? undefined,
          categories:    item.categories,
        };
      });
  }

  async currentStatement(identity: Identity): Promise<StatementWithItems> {
    const existing = await this.statementRepo.findActiveDraft(identity.id);
    // A submitted statement is frozen: return its stored snapshot, not a live
    // recompute (its projects are now accounted, so a live recompute would drop
    // them and the displayed statement would diverge from what was submitted).
    if (existing && existing.status === 'submitted') return existing;

    const header   = existing ?? await this.statementRepo.createHeader(identity.id, identity.name);
    const liveInputs = await this.computeLiveItems(identity.id, identity.role, identity.claims);
    const total = liveInputs.reduce((s, i) => s + i.amount, 0);
    const items = liveInputs.map((item, idx) => ({
      id:            -(idx + 1),
      statementId:   header.id,
      type:          item.type,
      label:         item.label,
      dealProjectId: item.dealProjectId ?? null,
      dealName:      item.dealName ?? null,
      amount:        item.amount,
      rulesDetail:   item.rulesDetail ?? null,
      quoteRef:      item.quoteRef ?? null,
      quoteDate:     item.quoteDate ?? null,
      contactId:     item.contactId ?? null,
      contactName:   item.contactName ?? null,
      categories:    item.categories ?? null,
      createdAt:     header.createdAt,
    }));
    return { ...header, total, items };
  }

  async submitStatement(statementId: number, identity: Identity): Promise<StatementWithItems> {
    const liveItems = await this.computeLiveItems(identity.id, identity.role, identity.claims);
    return this.statementRepo.submit(statementId, liveItems);
  }

  async createForCommercial(commercialId: number, commercialName: string): Promise<StatementWithItems> {
    const syntheticClaims = { crmuser_id: commercialId };
    const liveItems = await this.computeLiveItems(commercialId, 'commercial', syntheticClaims);
    return this.statementRepo.create(commercialId, commercialName, liveItems);
  }

  findAll()                                     { return this.statementRepo.findAll(); }
  findById(id: number)                          { return this.statementRepo.findById(id); }
  findByUser(userId: number)                    { return this.statementRepo.findByCommercialId(userId); }
  updateStatus(id: number, status: Parameters<StatementRepository['updateStatus']>[1]) {
    return this.statementRepo.updateStatus(id, status);
  }
  updateInvoicePath(id: number, path: string)   { return this.statementRepo.updateInvoicePath(id, path); }
  addFeeItem(id: number, input: FeeItemInput)   { return this.statementRepo.addFeeItem(id, input); }
  deleteFeeItem(sid: number, iid: number)       { return this.statementRepo.deleteFeeItem(sid, iid); }
  delete(id: number)                            { return this.statementRepo.delete(id); }
}
