import type { Rule, Condition } from '../domain/rule';
import { RuleEvaluator } from '../domain/evaluator';
import { RuleExecutor } from '../domain/executor';
import type { RuleRepository } from '../infrastructure/db/rule-repository';
import type { DataSourceRepository, DataSource } from '../infrastructure/db/data-source-repository';

export type RuleResult = {
  ruleId:   number;
  ruleName: string;
  commission: number;
};

export type ItemCommission = {
  data:       Record<string, unknown>;
  rootData?:  Record<string, unknown>;
  commission: number;
  rules:      RuleResult[];
};

export type RuleSummary = {
  ruleId:          number;
  ruleName:        string;
  totalCommission: number;
  matchCount:      number;
};

export type CommercialCommissionResult = {
  commercialId: number;
  items:        ItemCommission[];
  byRule:       RuleSummary[];
  grandTotal:   number;
};

export class RuleEngine {
  private readonly evaluator = new RuleEvaluator();
  private readonly executor  = new RuleExecutor();

  constructor(
    private readonly ruleRepo:       RuleRepository,
    private readonly dataSourceRepo: DataSourceRepository,
  ) {}

  async runForCommercial(commercialId: number): Promise<CommercialCommissionResult> {
    const [allRules, allDataSources] = await Promise.all([
      this.ruleRepo.findAllEnabled(),
      this.dataSourceRepo.findAll(),
    ]);

    // Tree rules: inheritance-based (children or root replace rules)
    // Modifier rules: standalone root rules with multiply/divide/add — applied after tree rules
    const treeRules     = allRules.filter(r => r.parentRuleId != null || r.conclusionMode === 'replace');
    const modifierRules = allRules.filter(r => r.parentRuleId == null && r.conclusionMode !== 'replace');

    const rootDS = allDataSources.find(ds => ds.isRoot && ds.parentDsId == null);
    if (!rootDS) throw new Error('Aucune ressource racine configurée (is_root manquant)');

    const subRootDS     = allDataSources.find(ds => ds.parentDsId === rootDS.id) ?? null;
    const globalDSs     = allDataSources.filter(ds => ds.isGlobal);

    const iteratedIds = new Set([rootDS.id, ...(subRootDS ? [subRootDS.id] : [])]);
    const globalIds   = new Set(globalDSs.map(ds => ds.id));
    const referencedDsIds = new Set<number>();
    for (const rule of allRules) {
      for (const cond of rule.conditions) {
        if (!iteratedIds.has(cond.dataSourceId) && !globalIds.has(cond.dataSourceId))
          referencedDsIds.add(cond.dataSourceId);
      }
    }
    const enrichmentDSs = allDataSources.filter(ds => referencedDsIds.has(ds.id));

    const baseCtx: Record<string, string> = { commercial_id: String(commercialId) };

    const globalContext: Record<number, Record<string, unknown>> = {};
    for (const ds of globalDSs) {
      const data = await this.fetchSingle(ds, baseCtx);
      if (data) globalContext[ds.id] = data;
    }

    const rootItems = await this.fetchItems(rootDS, baseCtx);
    const byRule    = new Map<number, RuleSummary>();
    const items:      ItemCommission[] = [];

    for (const rootItem of rootItems) {
      const rootCtx = { ...baseCtx, ...toStringRecord(rootItem) };

      if (subRootDS) {
        const subItems = await this.fetchItems(subRootDS, rootCtx);

        const rootContext: Record<number, Record<string, unknown>> = {
          ...globalContext,
          [rootDS.id]: rootItem,
        };
        for (const ds of enrichmentDSs) {
          const enriched = await this.fetchSingle(ds, rootCtx);
          if (enriched) rootContext[ds.id] = enriched;
        }

        const ruleResults:         RuleResult[] = [];
        let   itemCommission                     = 0;

        const ruleMatchedSubItems = new Map<number, Record<string, unknown>[]>();
        for (const rule of topologicalOrder(treeRules)) {
          let matching: Record<string, unknown>[];

          if (rule.parentRuleId != null) {
            const parentItems = ruleMatchedSubItems.get(rule.parentRuleId) ?? [];
            if (parentItems.length === 0) continue;
            if (!this.evaluateAcrossItems(rule.conditions, subItems, rootContext, subRootDS!.id)) continue;
            matching = parentItems;
          } else {
            matching = subItems.filter(subItem =>
              this.evaluator.evaluateAll(rule.conditions, { ...rootContext, [subRootDS!.id]: subItem }),
            );
          }

          if (matching.length > 0) ruleMatchedSubItems.set(rule.id, matching);
        }

        const effectiveSubItems = this.resolveInheritance(treeRules, ruleMatchedSubItems);

        for (const rule of treeRules) {
          const matchingSubItems = effectiveSubItems.get(rule.id);
          if (!matchingSubItems || matchingSubItems.length === 0 || !rule.conclusion) continue;

          const aggregated: Record<string, unknown> = {};
          for (const subItem of matchingSubItems) {
            for (const [k, v] of Object.entries(subItem)) {
              if (typeof v === 'number') aggregated[k] = ((aggregated[k] as number) ?? 0) + v;
            }
          }
          const leafData   = { ...rootItem, ...aggregated };
          const commission = this.executor.compute(rule.conclusion, leafData);
          if (commission <= 0) continue;

          if (!byRule.has(rule.id))
            byRule.set(rule.id, { ruleId: rule.id, ruleName: rule.name, totalCommission: 0, matchCount: 0 });
          byRule.get(rule.id)!.totalCommission += commission;
          byRule.get(rule.id)!.matchCount      += 1;
          itemCommission += commission;
          ruleResults.push({ ruleId: rule.id, ruleName: rule.name, commission });
        }

        // Phase 2: modifiers
        itemCommission = this.applyModifiers(modifierRules, rootContext, rootItem, itemCommission, byRule, ruleResults);

        if (itemCommission > 0)
          items.push({ data: rootItem, commission: itemCommission, rules: ruleResults });

      } else {
        const context: Record<number, Record<string, unknown>> = { ...globalContext, [rootDS.id]: rootItem };
        for (const ds of enrichmentDSs) {
          const enriched = await this.fetchSingle(ds, rootCtx);
          if (enriched) context[ds.id] = enriched;
        }

        const phase1 = this.evalRules(treeRules, context, rootItem, byRule);
        const total  = this.applyModifiers(modifierRules, context, rootItem, phase1.itemCommission, byRule, phase1.ruleResults);
        items.push({ data: rootItem, commission: total, rules: phase1.ruleResults });
      }
    }

    return {
      commercialId,
      items,
      byRule:     Array.from(byRule.values()).filter(r => r.matchCount > 0),
      grandTotal: items.reduce((sum, i) => sum + i.commission, 0),
    };
  }

  // Phase 1: evaluate tree rules (inheritance-based)
  private evalRules(
    rules:    Rule[],
    context:  Record<number, Record<string, unknown>>,
    leafData: Record<string, unknown>,
    byRule:   Map<number, RuleSummary>,
  ): { ruleResults: RuleResult[]; itemCommission: number } {
    const ruleResults: RuleResult[] = [];
    let itemCommission = 0;

    const rawMatched = new Map<number, true>();
    for (const rule of rules) {
      if (this.evaluator.evaluateAll(rule.conditions, context)) rawMatched.set(rule.id, true);
    }
    const firingIds = this.resolveInheritanceSingle(rules, rawMatched);

    for (const rule of rules) {
      if (!firingIds.has(rule.id) || !rule.conclusion) continue;
      const commission = this.executor.compute(rule.conclusion, leafData);
      if (!byRule.has(rule.id))
        byRule.set(rule.id, { ruleId: rule.id, ruleName: rule.name, totalCommission: 0, matchCount: 0 });
      if (commission > 0) {
        byRule.get(rule.id)!.totalCommission += commission;
        byRule.get(rule.id)!.matchCount      += 1;
        itemCommission += commission;
        ruleResults.push({ ruleId: rule.id, ruleName: rule.name, commission });
      }
    }

    return { ruleResults, itemCommission };
  }

  // Phase 2: apply independent modifier rules to the accumulated total
  private applyModifiers(
    modifiers:   Rule[],
    context:     Record<number, Record<string, unknown>>,
    leafData:    Record<string, unknown>,
    baseTotal:   number,
    byRule:      Map<number, RuleSummary>,
    ruleResults: RuleResult[],
  ): number {
    // Apply multiply/divide first (math precedence), then add — each group sorted by priority desc
    const byMode = (mode: string) =>
      modifiers.filter(r => r.conclusionMode === mode).sort((a, b) => b.priority - a.priority);

    let total = baseTotal;
    for (const rule of [...byMode('multiply'), ...byMode('divide'), ...byMode('add')]) {
      if (!rule.conclusion) continue;
      if (!this.evaluator.evaluateAll(rule.conditions, context)) continue;

      const prev  = total;
      const value = this.executor.compute(rule.conclusion, leafData);

      if      (rule.conclusionMode === 'multiply') total = total * value;
      else if (rule.conclusionMode === 'divide')   total = value > 0 ? total / value : total;
      else if (rule.conclusionMode === 'add')      total = total + value;

      const delta = total - prev;
      if (delta !== 0) {
        if (!byRule.has(rule.id))
          byRule.set(rule.id, { ruleId: rule.id, ruleName: rule.name, totalCommission: 0, matchCount: 0 });
        byRule.get(rule.id)!.totalCommission += delta;
        byRule.get(rule.id)!.matchCount      += 1;
        ruleResults.push({ ruleId: rule.id, ruleName: rule.name, commission: delta });
      }
    }
    return total;
  }

  private evaluateAcrossItems(
    conditions: Condition[],
    subItems:   Record<string, unknown>[],
    rootCtx:    Record<number, Record<string, unknown>>,
    subRootId:  number,
  ): boolean {
    if (conditions.length === 0) return false;
    const sat = (cond: Condition) =>
      subItems.some(s => this.evaluator.evaluateAll([cond], { ...rootCtx, [subRootId]: s }));
    let result = sat(conditions[0]);
    for (let i = 1; i < conditions.length; i++) {
      const cur = sat(conditions[i]);
      result = conditions[i].logicalOperator === 'or' ? result || cur : result && cur;
    }
    return result;
  }

  private resolveInheritanceSingle(rules: Rule[], rawMatched: Map<number, true>): Set<number> {
    const rulesById = new Map(rules.map(r => [r.id, r]));

    function isEffective(id: number): boolean {
      if (!rawMatched.has(id)) return false;
      const parent = rulesById.get(id)?.parentRuleId;
      return parent == null ? true : isEffective(parent);
    }

    const effective = new Set(rules.map(r => r.id).filter(isEffective));

    const firing = new Set<number>();
    for (const id of effective) {
      const hasReplacingChild = rules.some(
        r => r.parentRuleId === id && effective.has(r.id) && r.conclusionMode === 'replace',
      );
      if (!hasReplacingChild) firing.add(id);
    }

    for (const id of suppressLeafCompetitors(rules, firing)) firing.delete(id);
    return firing;
  }

  private resolveInheritance(
    rules:               Rule[],
    ruleMatchedSubItems: Map<number, Record<string, unknown>[]>,
  ): Map<number, Record<string, unknown>[]> {
    const rulesById = new Map(rules.map(r => [r.id, r]));

    function isEffective(id: number): boolean {
      if (!ruleMatchedSubItems.has(id)) return false;
      const parent = rulesById.get(id)?.parentRuleId;
      return parent == null ? true : isEffective(parent);
    }

    const effective = new Set(rules.map(r => r.id).filter(isEffective));

    const result = new Map<number, Record<string, unknown>[]>();
    for (const id of effective) result.set(id, [...(ruleMatchedSubItems.get(id) ?? [])]);

    for (const id of effective) {
      const replacingChildren = rules.filter(
        r => r.parentRuleId === id && effective.has(r.id) && r.conclusionMode === 'replace',
      );
      if (replacingChildren.length === 0) continue;

      const claimedByChildren = new Set<Record<string, unknown>>();
      for (const child of replacingChildren)
        for (const subItem of (result.get(child.id) ?? [])) claimedByChildren.add(subItem);

      const remaining = (result.get(id) ?? []).filter(s => !claimedByChildren.has(s));
      if (remaining.length === 0) result.delete(id);
      else result.set(id, remaining);
    }

    const firingIds = new Set(result.keys());
    for (const id of suppressLeafCompetitors(rules, firingIds)) result.delete(id);
    return result;
  }

  private async fetchItems(ds: DataSource, ctx: Record<string, string>): Promise<Record<string, unknown>[]> {
    const json = await this.apiFetch(this.resolveTemplate(ds.url, ctx), ds.method, ds.headers);
    if (Array.isArray(json)) return json as Record<string, unknown>[];
    if (json && typeof json === 'object') {
      const obj = json as Record<string, unknown>;
      if (Array.isArray(obj['data'])) return obj['data'] as Record<string, unknown>[];
    }
    return [];
  }

  private async fetchSingle(ds: DataSource, ctx: Record<string, string>): Promise<Record<string, unknown> | null> {
    const json = await this.apiFetch(this.resolveTemplate(ds.url, ctx), ds.method, ds.headers);
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const obj = json as Record<string, unknown>;
      if (obj['data'] && typeof obj['data'] === 'object' && !Array.isArray(obj['data']))
        return obj['data'] as Record<string, unknown>;
      return obj;
    }
    if (Array.isArray(json) && json.length > 0) return json[0] as Record<string, unknown>;
    return null;
  }

  private resolveTemplate(url: string, ctx: Record<string, string>): string {
    return url.replace(/\{(\w+)\}/g, (_, key: string) => ctx[key] ?? '');
  }

  private async apiFetch(url: string, method: string, headers: Record<string, string>, attempt = 0): Promise<unknown> {
    const crmBase  = process.env.CRM_BASE_URL  ?? '';
    const crmToken = process.env.CRM_API_TOKEN ?? '';
    const merged   = { ...headers };
    if (crmBase && crmToken && url.startsWith(crmBase) && !merged['Authorization'])
      merged['Authorization'] = `Bearer ${crmToken}`;

    await crmSemaphore.acquire();
    let res: Response;
    try {
      res = await fetch(url, { method, headers: merged });
    } finally {
      crmSemaphore.release();
    }

    if (res.status === 429 && attempt < 4) {
      const retryAfter = res.headers.get('Retry-After');
      const delay = retryAfter ? Number(retryAfter) * 1000 : Math.min(1000 * 2 ** attempt, 16000);
      await new Promise(r => setTimeout(r, delay));
      return this.apiFetch(url, method, headers, attempt + 1);
    }

    if (!res.ok) throw new Error(`Fetch ${url} → HTTP ${res.status}`);
    return res.json();
  }
}

class Semaphore {
  private queue: (() => void)[] = [];
  private running = 0;
  constructor(private readonly max: number) {}
  acquire(): Promise<void> {
    if (this.running < this.max) { this.running++; return Promise.resolve(); }
    return new Promise(resolve => this.queue.push(resolve));
  }
  release(): void {
    this.running--;
    const next = this.queue.shift();
    if (next) { this.running++; next(); }
  }
}

const crmSemaphore = new Semaphore(3);

function toStringRecord(obj: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(obj)
      .filter(([, v]) => v !== null && v !== undefined)
      .map(([k, v]) => [k, String(v)])
  );
}

function suppressLeafCompetitors(rules: Rule[], firingIds: Set<number>): Set<number> {
  const rulesById = new Map(rules.map(r => [r.id, r]));

  const getDepth = (id: number): number => {
    let d = 0, cur: number | null | undefined = rulesById.get(id)?.parentRuleId;
    while (cur != null) { d++; cur = rulesById.get(cur)?.parentRuleId; }
    return d;
  };

  const getAncestors = (id: number): Set<number> => {
    const set = new Set<number>();
    let cur: number | null | undefined = rulesById.get(id)?.parentRuleId;
    while (cur != null) { set.add(cur); cur = rulesById.get(cur)?.parentRuleId; }
    return set;
  };

  const ids        = [...firingIds];
  const toSuppress = new Set<number>();

  for (const idA of ids) {
    if (toSuppress.has(idA)) continue;
    const dA    = getDepth(idA);
    const ancsA = getAncestors(idA);
    if (ancsA.size === 0) continue;

    for (const idB of ids) {
      if (idA === idB || toSuppress.has(idB)) continue;
      if (getDepth(idB) <= dA) continue;
      if ([...getAncestors(idB)].some(a => ancsA.has(a))) {
        toSuppress.add(idA);
        break;
      }
    }
  }

  return toSuppress;
}

function topologicalOrder(rules: Rule[]): Rule[] {
  const rulesById = new Map(rules.map(r => [r.id, r]));
  const visited   = new Set<number>();
  const result:    Rule[] = [];

  function visit(rule: Rule) {
    if (visited.has(rule.id)) return;
    if (rule.parentRuleId != null) {
      const parent = rulesById.get(rule.parentRuleId);
      if (parent) visit(parent);
    }
    visited.add(rule.id);
    result.push(rule);
  }

  for (const rule of rules) visit(rule);
  return result;
}
