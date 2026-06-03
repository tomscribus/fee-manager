import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { OcrResult } from '../application/ocr-service';
import type { StatementService } from '../application/statement-service';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';
import { fetchEstimateItems, estimateItemsByProject } from '../application/estimate-items-service';
import { renderStatementPdf } from '../pdf/statement-pdf';
import { enrichItems } from '../pdf/enrich';
import type { HonoEnv } from '../middleware/auth';
import type { CrmClient } from '../infrastructure/crm-client';

export type InvoiceBackend = {
  store(id: number, file: File): Promise<string>;
  analyze(pathOrKey: string, statementTotal: number): Promise<OcrResult>;
};

const FORBIDDEN = { error: 'Accès refusé' } as const;

// Guards return a Response to short-circuit with, or null to proceed.
function requireAdmin(c: Context<HonoEnv>): Response | null {
  return c.get('identity').role === 'admin' ? null : c.json(FORBIDDEN, 403);
}

function requireNonAdmin(c: Context<HonoEnv>): Response | null {
  return c.get('identity').role === 'admin' ? c.json(FORBIDDEN, 403) : null;
}

// Loads a statement the caller may access (admin, or its owner). Returns the
// statement, or a Response (404 / 403) to short-circuit with.
async function loadOwnedStatement(
  c: Context<HonoEnv>,
  service: StatementService,
  id: number,
): Promise<StatementWithItems | Response> {
  const identity  = c.get('identity');
  const statement = await service.findById(id);
  if (!statement) return c.json({ error: 'Not found' }, 404);
  if (identity.role !== 'admin' && statement.commercialId !== identity.id) return c.json(FORBIDDEN, 403);
  return statement;
}

export function statementsRouter(service: StatementService, crm: CrmClient, invoiceBackend: InvoiceBackend) {
  const router = new Hono<HonoEnv>();

  // ── Identity ──────────────────────────────────────────────────────────────

  router.get('/me', (c) => {
    const { id, name, role } = c.get('identity');
    return c.json({ id, name, role }, 200);
  });

  // ── Estimates proxy (CRM) ─────────────────────────────────────────────────

  router.get('/estimates/:estimateId/items', async (c) => {
    return c.json(await fetchEstimateItems(crm, Number(c.req.param('estimateId'))), 200);
  });

  // ── Current draft (non-admin only) ────────────────────────────────────────

  router.get('/current', async (c) => {
    return requireNonAdmin(c) ?? c.json(await service.currentStatement(c.get('identity')), 200);
  });

  router.get('/current/enrich', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const statement = await service.currentStatement(c.get('identity'));
    return c.json(await enrichItems(crm, statement.items), 200);
  });

  router.get('/current/estimate-items', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const statement = await service.currentStatement(c.get('identity'));
    return c.json(await estimateItemsByProject(crm, statement), 200);
  });

  // ── Statement list / create ───────────────────────────────────────────────

  router.get('/', async (c) => {
    const identity = c.get('identity');
    const statements = identity.role === 'admin'
      ? await service.findAll()
      : await service.findByUser(identity.id);
    return c.json(statements, 200);
  });

  router.post(
    '/',
    zValidator('json', z.object({ commercial_id: z.number(), commercial_name: z.string().min(1) })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const { commercial_id, commercial_name } = c.req.valid('json');
      return c.json(await service.createForCommercial(commercial_id, commercial_name), 201);
    },
  );

  // ── Statement by ID ───────────────────────────────────────────────────────

  router.get('/:id', async (c) => {
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    return loaded instanceof Response ? loaded : c.json(loaded, 200);
  });

  router.delete('/:id', async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const deleted = await service.delete(Number(c.req.param('id')));
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  router.get('/:id/estimate-items', async (c) => {
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    return c.json(await estimateItemsByProject(crm, loaded), 200);
  });

  router.get('/:id/enrich', async (c) => {
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    return c.json(await enrichItems(crm, loaded.items), 200);
  });

  // ── Status transitions ────────────────────────────────────────────────────

  router.patch(
    '/:id/status',
    zValidator('json', z.object({ status: z.enum(['draft', 'submitted', 'validated', 'paid']) })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const id     = Number(c.req.param('id'));
      const status = c.req.valid('json').status;

      // A statement can only be paid once a conforming invoice has been uploaded
      // (invoicePath is set by the invoice route after its OCR check). Since that
      // upload requires the statement to be 'validated', this also guarantees the
      // statement went through validation.
      if (status === 'paid') {
        const statement = await service.findById(id);
        if (!statement) return c.json({ error: 'Not found' }, 404);
        if (!statement.invoicePath)
          return c.json({ error: 'Une facture conforme doit être déposée avant le paiement' }, 400);
      }

      const updated = await service.updateStatus(id, status);
      if (!updated) return c.json({ error: 'Not found' }, 404);
      return c.json(updated, 200);
    },
  );

  router.patch('/:id/submit', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    if (loaded.status !== 'draft') return c.json({ error: 'Seul un brouillon peut être soumis' }, 400);
    return c.json(await service.submitStatement(loaded.id, c.get('identity')), 200);
  });

  // ── Fee items (admin only) ────────────────────────────────────────────────

  router.post(
    '/:id/fee-items',
    zValidator('json', z.object({ label: z.string().min(1), amount: z.number() })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const { label, amount } = c.req.valid('json');
      const item = await service.addFeeItem(Number(c.req.param('id')), { type: 'manual', label, amount });
      return c.json(item, 201);
    },
  );

  router.delete('/:id/fee-items/:itemId', async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const deleted = await service.deleteFeeItem(Number(c.req.param('id')), Number(c.req.param('itemId')));
    if (!deleted) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  // ── PDF ───────────────────────────────────────────────────────────────────

  router.get('/:id/pdf', async (c) => {
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;

    const buffer = await renderStatementPdf(crm, loaded);
    return c.body(buffer as unknown as ReadableStream, 200, {
      'Content-Type':        'application/pdf',
      'Content-Disposition': `inline; filename="note-commission-${loaded.id}.pdf"`,
    });
  });

  // ── Invoice upload (non-admin only) ──────────────────────────────────────

  router.post('/:id/invoice', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    if (loaded.status !== 'validated')
      return c.json({ error: "La facture ne peut être uploadée qu'après validation" }, 400);

    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) return c.json({ error: 'Fichier manquant' }, 400);

    const storedPath = await invoiceBackend.store(loaded.id, file);
    const ocr = await invoiceBackend.analyze(storedPath, loaded.total);
    if (!ocr.match) {
      return c.json({ error: 'Facture non conforme', ocr }, 422);
    }

    const updated = await service.updateInvoicePath(loaded.id, storedPath);
    return c.json({ ...updated, ocr }, 200);
  });

  return router;
}
