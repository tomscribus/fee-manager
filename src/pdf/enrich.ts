import type { FeeItem } from '../infrastructure/db/statement-repository';
import type { PdfLineItem } from './StatementDocument';

const BASE  = process.env.CRM_BASE_URL  ?? '';
const TOKEN = process.env.CRM_API_TOKEN ?? '';

const headers = { Authorization: `Bearer ${TOKEN}` };

async function fetchJson(path: string): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, { headers });
  if (!res.ok) return null;
  return res.json();
}

async function getEstimate(id: number): Promise<{ contact_id: number; quote_ref: string } | null> {
  const json = await fetchJson(`/estimates/${id}`) as any;
  const data = json?.data ?? json;
  if (!data?.id) return null;
  return { contact_id: data.contact_id, quote_ref: data.quote_ref ?? '' };
}

async function getContactName(id: number): Promise<string> {
  const json = await fetchJson(`/contacts/${id}`) as any;
  const ct = json?.contact ?? json?.data ?? json;
  if (!ct) return '';
  const first = (ct.first_name ?? '').trim();
  const last  = (ct.last_name  ?? '').trim();
  return [first, last].filter(Boolean).join(' ') || ct.user_name || '';
}

export async function enrichItems(items: FeeItem[]): Promise<PdfLineItem[]> {
  const estimateIds = [...new Set(items.map(i => i.dealProjectId).filter((id): id is number => id !== null))];

  const estimateMap = new Map<number, { contact_id: number; quote_ref: string }>();
  await Promise.all(estimateIds.map(async id => {
    const est = await getEstimate(id);
    if (est) estimateMap.set(id, est);
  }));

  const contactIds = [...new Set([...estimateMap.values()].map(e => e.contact_id))];
  const contactMap = new Map<number, string>();
  await Promise.all(contactIds.map(async id => {
    const name = await getContactName(id);
    contactMap.set(id, name);
  }));

  return items.map((item, i) => {
    const est  = item.dealProjectId ? estimateMap.get(item.dealProjectId) : undefined;
    const name = est ? (contactMap.get(est.contact_id) ?? '') : '';
    return {
      index:       i + 1,
      contactId:   est?.contact_id ?? null,
      contactName: name,
      label:       item.label,
      quoteRef:    est?.quote_ref ?? '',
      amountHt:    item.amount,
    };
  });
}
