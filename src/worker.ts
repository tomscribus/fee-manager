import { drizzle } from 'drizzle-orm/d1';
import { HTTPException } from 'hono/http-exception';
import * as schema from './infrastructure/db/schema';
import type { Db } from './infrastructure/db/client';
import { CrmClient } from './infrastructure/crm-client';
import { buildApp } from './app';
import type { InvoiceBackend } from './routes/statements';
import type { Bindings } from './middleware/auth';

// Invoice backend: R2 for storage, OCR stubbed (no CLI tools in Workers).
// The R2 binding may be absent (it is currently disabled in wrangler.toml), so
// fail with a clear message instead of a TypeError on `bucket.put`.
function makeInvoiceBackend(bucket: R2Bucket | undefined): InvoiceBackend {
  return {
    async store(id, file) {
      if (!bucket) throw new HTTPException(503, { message: 'Stockage des factures indisponible (R2 non configuré)' });
      const ext = file.name.split('.').pop() ?? 'bin';
      const key = `invoices/statement-${id}-${Date.now()}.${ext}`;
      await bucket.put(key, file.stream());
      return key;
    },
    async analyze(_key, statementTotal) {
      return {
        success: true,
        match: true,
        invoiceTotals: { totalHt: null, tva: null, totalTtc: null },
        statementTotal,
        discrepancies: [],
      };
    },
  };
}

function createApp(env: Bindings) {
  // D1 and bun-sqlite share the same query API — cast is safe at runtime
  const db  = drizzle(env.DB as D1Database, { schema }) as unknown as Db;
  const crm = new CrmClient(env.CRM_BASE_URL ?? '', env.CRM_API_TOKEN ?? '');

  // FRONTEND_URL may hold several comma-separated origins (e.g. the custom
  // domain plus the *.pages.dev fallback during a domain migration).
  const corsOrigins = [
    'http://localhost:5173',
    ...(env.FRONTEND_URL?.split(',').map(o => o.trim()).filter(Boolean) ?? []),
  ];

  return buildApp({
    db,
    crm,
    invoiceBackend: makeInvoiceBackend(env.BUCKET as R2Bucket | undefined),
    corsOrigins,
  });
}

// Build the app once per isolate (env is stable for the isolate's lifetime).
// Rebuilding per request would also reset the CrmClient's Semaphore, making its
// concurrency limit a no-op.
let app: ReturnType<typeof createApp> | undefined;

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    app ??= createApp(env);
    return app.fetch(request, env as never);
  },
} satisfies ExportedHandler<Bindings>;
