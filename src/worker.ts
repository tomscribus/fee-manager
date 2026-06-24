import { drizzle } from 'drizzle-orm/d1';
import { HTTPException } from 'hono/http-exception';
import * as schema from './infrastructure/db/schema';
import type { Db } from './infrastructure/db/client';
import { CrmClient } from './infrastructure/crm-client';
import { buildApp } from './app';
import type { InvoiceBackend } from './routes/statements';
import type { Bindings } from './middleware/auth';
import { analyzeText, extractionFailed } from './application/ocr-core';

// Invoice backend in the Worker: R2 for storage, text extraction via Workers AI
// `toMarkdown` (Workers can't spawn pdftotext/tesseract). The R2 binding may be
// absent, so fail with a clear message instead of a TypeError on `bucket.put`.
function makeInvoiceBackend(bucket: R2Bucket | undefined, ai: Ai | undefined): InvoiceBackend {
  return {
    async store(id, file) {
      if (!bucket) throw new HTTPException(503, { message: 'Stockage des factures indisponible (R2 non configuré)' });
      const ext = file.name.split('.').pop() ?? 'bin';
      const key = `invoices/statement-${id}-${Date.now()}.${ext}`;
      // Conserve le type MIME pour que `toMarkdown` détecte bien le PDF.
      await bucket.put(key, file.stream(), { httpMetadata: { contentType: file.type || 'application/pdf' } });
      return key;
    },
    async analyze(key, expected) {
      if (!bucket || !ai) return extractionFailed(expected.totalHt, 'OCR indisponible (R2 ou Workers AI non configuré)');
      try {
        const obj = await bucket.get(key);
        if (!obj) return extractionFailed(expected.totalHt, 'Fichier introuvable dans le stockage');
        const blob = await obj.blob();
        // Markdown Conversion (Workers AI) : PDF/image → texte markdown (OCR inclus).
        const [doc] = await ai.toMarkdown([{ name: key.split('/').pop() ?? 'invoice.pdf', blob }]);
        if (!doc || !('data' in doc)) {
          return extractionFailed(expected.totalHt, doc && 'error' in doc ? doc.error : 'Conversion du document échouée');
        }
        return analyzeText(doc.data, expected);
      } catch (e) {
        return extractionFailed(expected.totalHt, (e as Error).message);
      }
    },
    async retrieve(key) {
      if (!bucket) return null;
      const obj = await bucket.get(key);
      if (!obj) return null;
      return { stream: obj.body, contentType: obj.httpMetadata?.contentType ?? 'application/pdf' };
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
    invoiceBackend: makeInvoiceBackend(env.BUCKET as R2Bucket | undefined, env.AI as Ai | undefined),
    corsOrigins,
    company: { name: env.COMPANY_NAME ?? '', iban: env.COMPANY_IBAN ?? '', bic: env.COMPANY_BIC ?? '' },
  });
}

// Build the app PER REQUEST (not per isolate). The CrmClient holds a Semaphore
// that queues promise resolvers; sharing it across concurrent requests makes one
// request resolve a promise created in another request's I/O context, which the
// Workers runtime forbids — the waiting request then hangs forever and the runtime
// cancels it ("code had hung and would never generate a response" → 500). A fresh
// app per request gives each request its own CrmClient/Semaphore, so concurrency is
// still bounded WITHIN a request (the only scope that matters: enrich/generateBatch
// fan-out) without any cross-request promise sharing. App construction is pure
// in-memory object wiring (no I/O), so the per-request cost is negligible.
export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    return createApp(env).fetch(request, env as never);
  },
} satisfies ExportedHandler<Bindings>;
