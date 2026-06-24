import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { OcrResult, Expected } from '../application/ocr-service';
import type { StatementService } from '../application/statement-service';
import type { StatementWithItems } from '../infrastructure/db/statement-repository';
import { fetchEstimateItems, estimateItemsByProject } from '../application/estimate-items-service';
import { enrichItems } from '../application/enrich';
import type { HonoEnv } from '../middleware/auth';
import type { CrmClient } from '../infrastructure/crm-client';
import type { BillingRepository } from '../infrastructure/db/billing-repository';

export type InvoiceBackend = {
  store(id: number, file: File): Promise<string>;
  analyze(pathOrKey: string, expected: Expected): Promise<OcrResult>;
  retrieve(pathOrKey: string): Promise<{ stream: ReadableStream; contentType: string } | null>;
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

export function statementsRouter(service: StatementService, crm: CrmClient, invoiceBackend: InvoiceBackend, billingRepo: BillingRepository) {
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

  // ── Current statement (non-admin only) ────────────────────────────────────

  // The commercial/affilié only ever sees their VALIDATED/ACCEPTED statement
  // (or null). Generated ones are admin-only and invisible until validated.
  router.get('/current', async (c) => {
    return requireNonAdmin(c) ?? c.json(await service.visibleStatement(c.get('identity')), 200);
  });

  router.get('/current/enrich', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const statement = await service.visibleStatement(c.get('identity'));
    return c.json(statement ? await enrichItems(crm, statement.items) : [], 200);
  });

  router.get('/current/estimate-items', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const statement = await service.visibleStatement(c.get('identity'));
    return c.json(statement ? await estimateItemsByProject(crm, statement) : {}, 200);
  });

  // ── Statement list / create ───────────────────────────────────────────────

  router.get('/', async (c) => {
    const identity = c.get('identity');
    const statements = identity.role === 'admin'
      ? await service.findAll()
      : await service.findByUser(identity.id);
    return c.json(statements, 200);
  });

  // Admin (re)génère le relevé d'une personne. Feed unifié clé sur crmuser_id :
  // le CRM résout la population (interne / propriétaire d'agence / membre).
  router.post(
    '/generate',
    zValidator('json', z.object({
      crmuser_id: z.number(),
      name:       z.string().min(1),
    })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const { crmuser_id, name } = c.req.valid('json');
      const st = await service.generateForPerson(crmuser_id, name);
      // null = aucune commission → pas de relevé créé (skip).
      return c.json(st, st ? 201 : 200);
    },
  );

  // Crmusers candidats à un relevé (ont des devis installés) → « Générer tous »
  // n'itère que sur eux au lieu des ~581.
  router.get('/candidates', async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    const json = await crm.get<{ data?: number[] }>('/estimates/installed-crmusers');
    return c.json({ data: json.data ?? [] }, 200);
  });

  // Génération par lot CÔTÉ SERVEUR : le navigateur envoie quelques chunks au lieu
  // de ~99 requêtes ; le worker génère en interne (un seul sémaphore CRM borne le
  // débit) → plus de rate-limit/500 en rafale.
  router.post(
    '/generate-all',
    zValidator('json', z.object({
      people: z.array(z.object({ crmuser_id: z.number(), name: z.string().min(1) })).min(1).max(200),
    })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const { people } = c.req.valid('json');
      const tally = await service.generateBatch(people.map(p => ({ crmuserId: p.crmuser_id, name: p.name })));
      return c.json(tally, 200);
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
    zValidator('json', z.object({ status: z.enum(['generated', 'validated', 'accepted', 'paid']) })),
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

  // Commercial accepts their VALIDATED statement (explicit agreement → accepted).
  router.patch('/:id/accept', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    if (loaded.status !== 'validated')
      return c.json({ error: 'Seul un relevé validé peut être accepté' }, 400);
    // L'acceptation vaut accord de facturation : une facture conforme doit avoir
    // été déposée au préalable (invoicePath n'est posé qu'après contrôle OCR).
    if (!loaded.invoicePath)
      return c.json({ error: 'Une facture conforme doit être déposée avant d\'accepter le relevé' }, 400);
    return c.json(await service.updateStatus(loaded.id, 'accepted'), 200);
  });

  // Commercial refuses their VALIDATED statement with a reason → contested.
  // The admin can then address it and send it back to validated.
  router.patch(
    '/:id/refuse',
    zValidator('json', z.object({ comment: z.string().min(1) })),
    async (c) => {
      const denied = requireNonAdmin(c);
      if (denied) return denied;
      const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
      if (loaded instanceof Response) return loaded;
      if (loaded.status !== 'validated')
        return c.json({ error: 'Seul un relevé validé peut être refusé' }, 400);
      return c.json(await service.refuse(loaded.id, c.req.valid('json').comment), 200);
    },
  );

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

  // Admin overrides a fee line amount with a justification — generated only.
  router.patch(
    '/:id/fee-items/:itemId',
    zValidator('json', z.object({ amount: z.number(), comment: z.string().min(1) })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const statement = await service.findById(Number(c.req.param('id')));
      if (!statement) return c.json({ error: 'Not found' }, 404);
      if (statement.status !== 'generated' && statement.status !== 'contested')
        return c.json({ error: "Seules les lignes d'un relevé à valider ou contesté sont modifiables" }, 400);
      const { amount, comment } = c.req.valid('json');
      const item = await service.editFeeItem(statement.id, Number(c.req.param('itemId')), amount, comment);
      if (!item) return c.json({ error: 'Not found' }, 404);
      return c.json(item, 200);
    },
  );

  // Aide à la revue admin : coche « lu/vérifié » sur une ligne (indicatif, n'affecte
  // ni le montant ni le total).
  router.patch(
    '/:id/fee-items/:itemId/reviewed',
    zValidator('json', z.object({ reviewed: z.boolean() })),
    async (c) => {
      const denied = requireAdmin(c);
      if (denied) return denied;
      const { reviewed } = c.req.valid('json');
      const item = await service.setFeeItemReviewed(Number(c.req.param('id')), Number(c.req.param('itemId')), reviewed);
      if (!item) return c.json({ error: 'Not found' }, 404);
      return c.json(item, 200);
    },
  );

  // ── Invoice ──────────────────────────────────────────────────────────────

  // Sert le fichier facture stocké (admin ou propriétaire du relevé).
  router.get('/:id/invoice', async (c) => {
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    if (!loaded.invoicePath) return c.json({ error: 'Aucune facture déposée' }, 404);
    const file = await invoiceBackend.retrieve(loaded.invoicePath);
    if (!file) return c.json({ error: 'Fichier introuvable' }, 404);
    const name = loaded.invoicePath.split('/').pop() ?? 'facture.pdf';
    return c.body(file.stream, 200, {
      'Content-Type':        file.contentType,
      'Content-Disposition': `inline; filename="${name}"`,
    });
  });

  // Upload de la facture (non-admin only).
  router.post('/:id/invoice', async (c) => {
    const denied = requireNonAdmin(c);
    if (denied) return denied;
    const loaded = await loadOwnedStatement(c, service, Number(c.req.param('id')));
    if (loaded instanceof Response) return loaded;
    if (loaded.status !== 'validated' && loaded.status !== 'accepted')
      return c.json({ error: "La facture ne peut être uploadée qu'après validation" }, 400);

    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) return c.json({ error: 'Fichier manquant' }, 400);

    const storedPath = await invoiceBackend.store(loaded.id, file);
    // Lignes attendues = celles du relevé : chaque ligne doit être reproduite
    // dans la facture (montant strict + libellé présent), en plus des totaux.
    // vatEligible (depuis les infos de facturation du payé) : un non-assujetti
    // (293 B) facture en HT seul → on n'exige pas de TTC. Défaut = assujetti.
    const billing = await billingRepo.findByCrmuser(loaded.commercialId);
    const expected = {
      totalHt:     loaded.total,
      lines:       loaded.items.map(it => ({ label: it.label, amountHt: it.amount })),
      vatEligible: billing?.vatEligible ?? true,
    };
    const ocr = await invoiceBackend.analyze(storedPath, expected);
    if (!ocr.match) {
      return c.json({ error: 'Facture non conforme', ocr }, 422);
    }

    const updated = await service.updateInvoicePath(loaded.id, storedPath);
    return c.json({ ...updated, ocr }, 200);
  });

  return router;
}
