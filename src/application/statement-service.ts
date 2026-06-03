import type { StatementRepository, Statement, StatementWithItems, FeeItem, FeeItemInput } from '../infrastructure/db/statement-repository';
import type { RuleEngine } from './rule-engine';

export class StatementService {
  constructor(
    private readonly statementRepo: StatementRepository,
    private readonly engine: RuleEngine,
  ) {}

  private async computeLiveItems(commercialId: number): Promise<FeeItemInput[]> {
    const accountedIds = await this.statementRepo.getAccountedProjectIds(commercialId);
    const result = await this.engine.runForCommercial(commercialId);
    return result.items
      .filter(item => {
        const estimateId = item.data['id'] as number | undefined;
        return item.commission > 0 && (estimateId == null || !accountedIds.has(estimateId));
      })
      .map(item => {
        const estimateId   = item.data['id'] as number | undefined;
        const estimateName = String(item.data['name'] ?? item.data['id'] ?? '');
        return {
          type:          'rule_commission' as const,
          label:         estimateName || `Devis #${estimateId}`,
          dealProjectId: estimateId,
          dealName:      estimateName,
          amount:        item.commission,
        };
      });
  }

  private async getOrCreateDraftHeader(commercialId: number, commercialName: string): Promise<Statement> {
    const existing = await this.statementRepo.findActiveDraft(commercialId);
    if (existing) {
      const { items: _items, ...header } = existing;
      return header as Statement;
    }
    return this.statementRepo.createHeader(commercialId, commercialName);
  }

  async currentStatement(commercialId: number, commercialName: string): Promise<StatementWithItems> {
    const header = await this.getOrCreateDraftHeader(commercialId, commercialName);
    const liveInputs = await this.computeLiveItems(commercialId);
    const total = liveInputs.reduce((s, i) => s + i.amount, 0);
    const items: FeeItem[] = liveInputs.map((item, idx) => ({
      id:            -(idx + 1),
      statementId:   header.id,
      type:          item.type,
      label:         item.label,
      dealProjectId: item.dealProjectId ?? null,
      dealName:      item.dealName ?? null,
      amount:        item.amount,
      createdAt:     header.createdAt,
    }));
    return { ...header, total, items };
  }

  async createForCommercial(commercialId: number, commercialName: string): Promise<StatementWithItems> {
    const liveItems = await this.computeLiveItems(commercialId);
    return this.statementRepo.create(commercialId, commercialName, liveItems);
  }

  async validateStatement(statementId: number, commercialId: number): Promise<StatementWithItems> {
    const liveItems = await this.computeLiveItems(commercialId);
    await this.statementRepo.replaceItems(statementId, liveItems);
    await this.statementRepo.updateStatus(statementId, 'validated');
    return (await this.statementRepo.findById(statementId))!;
  }

  findAll()                                    { return this.statementRepo.findAll(); }
  findById(id: number)                         { return this.statementRepo.findById(id); }
  updateStatus(id: number, status: Parameters<StatementRepository['updateStatus']>[1]) {
    return this.statementRepo.updateStatus(id, status);
  }
  updateInvoicePath(id: number, path: string)  { return this.statementRepo.updateInvoicePath(id, path); }
  addFeeItem(id: number, input: FeeItemInput)  { return this.statementRepo.addFeeItem(id, input); }
  deleteFeeItem(sid: number, iid: number)      { return this.statementRepo.deleteFeeItem(sid, iid); }
  delete(id: number)                           { return this.statementRepo.delete(id); }
}
