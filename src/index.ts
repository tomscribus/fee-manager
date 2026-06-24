import { join } from 'path';
import { db } from './infrastructure/db/client';
import { CrmClient } from './infrastructure/crm-client';
import { analyzeInvoice } from './application/ocr-service';
import { buildApp } from './app';
import type { InvoiceBackend } from './routes/statements';

await Bun.write('./uploads/invoices/.gitkeep', '');

const UPLOADS_DIR = './uploads/invoices';

const bunInvoiceBackend: InvoiceBackend = {
  async store(id, file) {
    const ext      = file.name.split('.').pop() ?? 'bin';
    const filename = `statement-${id}-${Date.now()}.${ext}`;
    const path     = join(UPLOADS_DIR, filename);
    await Bun.write(path, file);
    return path;
  },
  analyze: analyzeInvoice,
  async retrieve(path) {
    const f = Bun.file(path);
    if (!(await f.exists())) return null;
    return { stream: f.stream(), contentType: f.type || 'application/pdf' };
  },
};

const crm = new CrmClient(process.env.CRM_BASE_URL ?? '', process.env.CRM_API_TOKEN ?? '');
const app = buildApp({
  db, crm, invoiceBackend: bunInvoiceBackend,
  company: { name: process.env.COMPANY_NAME ?? '', iban: process.env.COMPANY_IBAN ?? '', bic: process.env.COMPANY_BIC ?? '' },
});

export default {
  port: 3000,
  fetch: app.fetch,
};
