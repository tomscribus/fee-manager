import type { FeeItem } from '../infrastructure/db/statement-repository';
import type { CrmClient } from '../infrastructure/crm-client';

// Une ligne enrichie du nom de contact (résolu en live via le CRM) — utilisée
// par les routes /enrich (vues admin & commercial).
export type EnrichedLine = {
  index:       number;
  contactId:   number | null;
  contactName: string;
  label:       string;
  quoteRef:    string;
  quoteDate:   string | null;
  amountHt:    number;
};

type ContactDto = { first_name?: string; last_name?: string; user_name?: string };
type ContactResponse = { contact?: ContactDto; data?: ContactDto } & ContactDto;

async function fetchContactName(crm: CrmClient, id: number): Promise<string> {
  const json = await crm.getOptional<ContactResponse>(`/contacts/${id}`);
  const ct = json?.contact ?? json?.data ?? json;
  if (!ct) return '';
  const first = (ct.first_name ?? '').trim();
  const last  = (ct.last_name  ?? '').trim();
  return [first, last].filter(Boolean).join(' ') || ct.user_name || '';
}

export async function enrichItems(crm: CrmClient, items: FeeItem[]): Promise<EnrichedLine[]> {
  // Fetch contact names only for items that have a contactId but no stored contactName
  const missingContactIds = [...new Set(
    items
      .filter(i => i.contactId != null && !i.contactName)
      .map(i => i.contactId as number),
  )];

  const contactMap = new Map<number, string>();
  await Promise.all(missingContactIds.map(async id => {
    contactMap.set(id, await fetchContactName(crm, id));
  }));

  return items.map((item, i) => ({
    index:       i + 1,
    contactId:   item.contactId ?? null,
    contactName: item.contactName || (item.contactId ? (contactMap.get(item.contactId) ?? '') : ''),
    label:       item.label,
    quoteRef:    item.quoteRef ?? '',
    quoteDate:   item.quoteDate ?? null,
    amountHt:    item.amount,
  }));
}
