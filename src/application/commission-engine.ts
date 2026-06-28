import { RuleEngine, type RuleRecord } from '../domain/rule-engine';
import type { RuleRepository } from '../infrastructure/db/rule-repository';
import type { RuleSetRepository } from '../infrastructure/db/rule-set-repository';
import type { CrmClient } from '../infrastructure/crm-client';
import type { RulesDetailEntry } from '../infrastructure/db/schema';

export type CommissionItem = {
  data:       RuleRecord;          // the estimate the rules fired on
  amount:     number;              // total commission
  rules:      RulesDetailEntry[];  // per-rule breakdown
  categories: string[];            // distinct operation categories of the estimate
};

// Adapts the generic RuleEngine to the commission domain: pulls estimates from the
// CRM, runs the engine, then derives the commission-specific bits (operation
// categories, and the "amount → commission" rule breakdown). The engine itself
// stays domain-agnostic.
export class CommissionEngine {
  private readonly engine = new RuleEngine();

  constructor(
    private readonly ruleRepo:    RuleRepository,
    private readonly ruleSetRepo: RuleSetRepository,
    private readonly crm:         CrmClient,
  ) {}

  async run(estimatesUrl: string, dataSourceId: number): Promise<CommissionItem[]> {
    const [rules, ruleSets] = await Promise.all([
      this.ruleRepo.findAllEnabled(),
      // Only the rule sets bound to the data source being computed run here —
      // that's what keeps internal vs affiliate logic apart.
      this.ruleSetRepo.findAllEnabledByDataSource(dataSourceId),
    ]);
    const estimates = await this.fetchEstimates(estimatesUrl);

    // Fige la version EXACTE appliquée pour chaque règle (audit) : on récupère la
    // version courante de chaque règle au moment du calcul.
    const versionByRuleId = new Map(rules.map(r => [r.id, r.currentVersionId]));

    return this.engine.calculate(estimates, ruleSets, rules).map(outcome => ({
      data:       outcome.data,
      amount:     outcome.amount,
      categories: operationCategories(outcome.data),
      rules:      outcome.rules.map(h => ({ ruleId: h.ruleId, ruleName: h.ruleName, commission: h.amount, op: h.op, value: h.value, terms: h.terms, ruleVersionId: versionByRuleId.get(h.ruleId) ?? null })),
    }));
  }

  // The CRM paginates ({ data, total, page, pages, per_page }); fetch every page so
  // commercials/affiliates with more than one page of estimates aren't truncated.
  private async fetchEstimates(url: string): Promise<RuleRecord[]> {
    // Garde-fous : un CRM qui annonce un `pages` énorme (ou ne décrémente jamais)
    // ferait boucler sans fin → on plafonne et on s'arrête sur une page vide.
    // per_page=200 × 50 = 10 000 devis/commercial, très au-dessus du réel.
    const MAX_PAGES = 50;
    const all: RuleRecord[] = [];
    let page  = 1;
    let pages = 1;
    do {
      const pageUrl = new URL(url);
      pageUrl.searchParams.set('page', String(page));
      const json = await this.crm.request<{ data?: RuleRecord[]; pages?: number }>(pageUrl.toString());
      const rows = json.data ?? [];
      all.push(...rows);
      pages = json.pages ?? 1;
      if (rows.length === 0) break;   // sécurité : page vide → on arrête même si `pages` dit le contraire
      page += 1;
    } while (page <= pages && page <= MAX_PAGES);
    if (pages > MAX_PAGES) console.error(`fetchEstimates: plafond ${MAX_PAGES} pages atteint (CRM annonce ${pages}) pour ${url}`);
    return all;
  }
}

// Distinct operation categories across an estimate's line items.
export function operationCategories(estimate: RuleRecord): string[] {
  const lines = Array.isArray(estimate['lines']) ? (estimate['lines'] as RuleRecord[]) : [];
  return [...new Set(lines.map(l => l['operation_category'] as string | undefined).filter((c): c is string => !!c))];
}
