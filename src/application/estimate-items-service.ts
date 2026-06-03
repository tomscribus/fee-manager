import type { CrmClient } from '../infrastructure/crm-client';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';

// Proxies the CRM's estimate-items endpoint; returns [] on any failure so a
// missing/unreachable estimate never breaks the caller.
export async function fetchEstimateItems(crm: CrmClient, id: number): Promise<unknown[]> {
  try {
    const json = await crm.get<{ data?: unknown[] } | unknown[]>(`/estimate-items?estimate_id=${id}&per_page=50`);
    return Array.isArray(json) ? json : ((json as { data?: unknown[] }).data ?? []);
  } catch {
    return [];
  }
}

// Estimate items keyed by deal/project id, for every distinct item of the statement.
export async function estimateItemsByProject(crm: CrmClient, statement: StatementWithItems): Promise<Record<number, unknown[]>> {
  const ids = [...new Set(statement.items.map(i => i.dealProjectId).filter((id): id is number => id !== null))];
  const entries = await Promise.all(ids.map(async id => [id, await fetchEstimateItems(crm, id)] as const));
  return Object.fromEntries(entries);
}
