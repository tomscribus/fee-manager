import { Hono, type MiddlewareHandler } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { OcrResult, Expected } from '../application/ocr-service';
import type { StatementService } from '../application/statement-service';
import { estimateItemsByProject } from '../application/estimate-items-service';
import { enrichItems } from '../application/enrich';
import { canManage, isBackOffice, PERM, type HonoEnv } from '../middleware/auth';
import { requirePermission, requireAnyPermission, requireCommercial, FORBIDDEN } from '../middleware/guards';
import { canTransition, isEditable, ADMIN_SETTABLE_STATUSES } from '../domain/statement-status';
import type { CrmClient } from '../infrastructure/crm-client';
import type { BillingRepository } from '../infrastructure/db/billing-repository';

export type InvoiceBackend = {
  store(id: number, file: File): Promise<string>;
  analyze(pathOrKey: string, expected: Expected): Promise<OcrResult>;
  retrieve(pathOrKey: string): Promise<{ stream: ReadableStream; contentType: string } | null>;
};

// Cache module-level (persiste entre requêtes dans le même isolate Worker) de la liste des
// crmusers candidats. La requête CRM /estimates/installed-crmusers est lourde et la liste
// change lentement → on la garde quelques minutes pour que « Générer pour TOUS » (qui appelle
// /candidates) soit quasi instantané dès le 2e clic. Pas d'invalidation : générer un relevé
// ne change pas QUI est candidat (= qui a des devis installés).
let candidatesCache: { at: number; data: number[] } | null = null;
const CANDIDATES_TTL_MS = 5 * 60 * 1000;

// Clôture mensuelle : mois 'YYYY-MM' → dernier jour du mois 'YYYY-MM-DD' (borne haute cumulative
// passée au service). Absent = pas de borne (rétro-compatible ; le défaut « mois précédent » est
// posé côté UI). `new Date(y, m, 0)` = jour 0 du mois suivant = dernier jour du mois voulu.
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
function monthEndDate(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export function statementsRouter(service: StatementService, crm: CrmClient, invoiceBackend: InvoiceBackend, billingRepo: BillingRepository) {
  const router = new Hono<HonoEnv>();

  // Middleware : charge le relevé de :id, vérifie l'accès (admin-dans-son-périmètre
  // OU propriétaire) et le pose dans le contexte. 404 si absent, 403 hors périmètre.
  // Les handlers le récupèrent via `c.get('statement')!` (présence garantie ici).
  const loadStatement: MiddlewareHandler<HonoEnv> = async (c, next) => {
    const statement = await service.findById(Number(c.req.param('id')));
    if (!statement) return c.json({ error: 'Not found' }, 404);
    const me = c.get('identity');
    const ok = isBackOffice(me) ? canManage(me, statement) : statement.commercialId === me.id;
    if (!ok) return c.json(FORBIDDEN, 403);
    c.set('statement', statement);
    await next();
  };

  // ── Identity ──────────────────────────────────────────────────────────────

  router.get('/me', (c) => {
    const { id, name, perms, managedCrmusers, canImpersonate } = c.get('identity');
    return c.json({ id, name, perms, managedCrmusers, canImpersonate: !!canImpersonate }, 200);
  });

  // ── Current statement (non-admin only) ────────────────────────────────────

  // The commercial/affilié only ever sees their VALIDATED/ACCEPTED statement
  // (or null). Generated ones are admin-only and invisible until validated.
  router.get('/current', requireCommercial, async (c) => {
    const st = await service.visibleStatement(c.get('identity'));
    if (!st) return c.json(null, 200);
    // Statut TVA effectif (figé au dépôt facture, sinon live billing) → l'appel à
    // facture l'utilise pour n'afficher TVA/TTC que si le payé est assujetti.
    const billing = await billingRepo.findByCrmuser(st.commercialId);
    return c.json({ ...st, vatEligible: st.vatEligible ?? billing?.vatEligible ?? true }, 200);
  });

  router.get('/current/enrich', requireCommercial, async (c) => {
    const statement = await service.visibleStatement(c.get('identity'));
    return c.json(statement ? await enrichItems(crm, statement.items) : [], 200);
  });

  router.get('/current/estimate-items', requireCommercial, async (c) => {
    const statement = await service.visibleStatement(c.get('identity'));
    return c.json(statement ? await estimateItemsByProject(crm, statement) : {}, 200);
  });

  // Prévisionnel du commercial : TOUTES ses commissions éligibles pas encore validées/payées
  // (cumulatif « à ce jour », le feed ne renvoyant jamais de commissionnement futur). LECTURE
  // SEULE — aucun relevé créé. Le front groupe par mois. Estimation non validée (l'admin peut
  // ajuster) → affichée « sous réserve de validation ».
  router.get('/preview', requireCommercial, async (c) => {
    const { items, total } = await service.previewCommissions(c.get('identity').id);
    return c.json({ total, items }, 200);
  });

  // ── Statement list / create ───────────────────────────────────────────────

  router.get('/', async (c) => {
    const identity = c.get('identity');
    // Payé (pas de perm back-office) → ses propres relevés. Back-office → son périmètre d'ownership.
    if (!isBackOffice(identity)) return c.json(await service.findByUser(identity.id), 200);
    const all = await service.findAll();
    return c.json(all.filter(s => canManage(identity, s)), 200);
  });

  // Admin (re)génère le relevé d'une personne. Feed unifié clé sur crmuser_id :
  // le CRM résout la population (interne / propriétaire d'agence / membre).
  router.post(
    '/generate',
    zValidator('json', z.object({
      crmuser_id:   z.number(),
      name:         z.string().min(1),
      id_affiliate: z.number().optional(),   // population (0 interne, >0 affilié) → périmètre + filtrage
      month:        z.string().regex(MONTH_RE).optional(),   // clôture 'YYYY-MM' → borne fin de mois
    })),
    requirePermission(PERM.STATEMENTS),
    async (c) => {
      const { crmuser_id, name, id_affiliate = 0, month } = c.req.valid('json');
      if (!canManage(c.get('identity'), { commercialId: crmuser_id })) return c.json(FORBIDDEN, 403);
      const { statement, created } = await service.generateForPerson(crmuser_id, name, id_affiliate, month ? monthEndDate(month) : undefined);
      // 201 = nouveau relevé ; 200 = déjà ouvert (renvoyé tel quel) ou null (rien d'éligible).
      return c.json(statement, statement && created ? 201 : 200);
    },
  );

  // Crmusers candidats à un relevé (ont des devis installés) → « Générer tous »
  // n'itère que sur eux au lieu des ~581.
  router.get('/candidates', requirePermission(PERM.STATEMENTS), async (c) => {
    const now = Date.now();
    if (!candidatesCache || now - candidatesCache.at >= CANDIDATES_TTL_MS) {
      const json = await crm.get<{ data?: number[] }>('/estimates/installed-crmusers');
      candidatesCache = { at: now, data: json.data ?? [] };
    }
    // On CACHE la liste complète (partagée), et on la SCOPE par ownership : un manager ne
    // reçoit que ses crmusers gérés (la génération est de toute façon re-gardée serveur).
    const identity = c.get('identity');
    const data = candidatesCache.data.filter(id => canManage(identity, { commercialId: id }));
    return c.json({ data }, 200);
  });

  // Génération par lot CÔTÉ SERVEUR : le navigateur envoie quelques chunks au lieu
  // de ~99 requêtes ; le worker génère en interne (un seul sémaphore CRM borne le
  // débit) → plus de rate-limit/500 en rafale.
  router.post(
    '/generate-all',
    zValidator('json', z.object({
      people: z.array(z.object({
        crmuser_id: z.number(), name: z.string().min(1), id_affiliate: z.number().optional(),
      })).min(1).max(200),
      month: z.string().regex(MONTH_RE).optional(),   // clôture 'YYYY-MM' → borne commune au lot
    })),
    requirePermission(PERM.STATEMENTS),
    async (c) => {
      const identity = c.get('identity');
      const { people: rawPeople, month } = c.req.valid('json');
      // On ne génère que les gens du périmètre du manager (silencieusement filtré).
      const people = rawPeople.filter(p => canManage(identity, { commercialId: p.crmuser_id }));
      const tally = await service.generateBatch(
        people.map(p => ({ crmuserId: p.crmuser_id, name: p.name, idAffiliate: p.id_affiliate ?? 0 })),
        8,
        month ? monthEndDate(month) : undefined,
      );
      return c.json(tally, 200);
    },
  );

  // ── Statement by ID ───────────────────────────────────────────────────────

  router.get('/:id', loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    // Statut TVA EFFECTIF : figé (snapshot au dépôt facture) sinon live billing_info.
    // Permet à l'admin/manager de voir le bon traitement (TTC vs HT non-assujetti).
    const billing = await billingRepo.findByCrmuser(loaded.commercialId);
    const vatEligible = loaded.vatEligible ?? billing?.vatEligible ?? true;
    return c.json({ ...loaded, vatEligible }, 200);
  });

  router.delete('/:id', requirePermission(PERM.STATEMENTS), loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    await service.delete(loaded.id);
    return c.body(null, 204);
  });

  // Purge manuelle (outil PILOTE) : supprime un relevé + TOUTES ses fees, quel que soit
  // son statut. Permission DÉDIÉE fees.purge (pas les droits manager) ; ownership global
  // (pas de loadStatement — la perm suffit). Tracé en audit. À retirer post-pilote.
  router.delete('/:id/purge', requirePermission(PERM.PURGE), async (c) => {
    const id = Number(c.req.param('id'));
    const res = await service.purge(id);
    if (!res) return c.json({ error: 'Not found' }, 404);
    return c.json({ purged: true, statementId: id, feesDeleted: res.feesDeleted }, 200);
  });

  router.get('/:id/estimate-items', loadStatement, async (c) => {
    return c.json(await estimateItemsByProject(crm, c.get('statement')!), 200);
  });

  router.get('/:id/enrich', loadStatement, async (c) => {
    return c.json(await enrichItems(crm, c.get('statement')!.items), 200);
  });

  // ── Status transitions ────────────────────────────────────────────────────

  router.patch(
    '/:id/status',
    zValidator('json', z.object({ status: z.enum(ADMIN_SETTABLE_STATUSES) })),
    requirePermission(PERM.STATEMENTS),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      const status = c.req.valid('json').status;

      // Un relevé CONTESTÉ se revalide via /revalidate (qui route selon l'origine du refus :
      // commercial → validated, DAF → accepted). Interdit ici pour ne pas court-circuiter ce
      // routage (sinon un manager pourrait renvoyer un refus DAF au commercial par erreur).
      if (loaded.status === 'contested')
        return c.json({ error: "Un relevé contesté se revalide via /revalidate" }, 400);

      // La machine d'états est la source de vérité : l'admin ne peut suivre que les
      // transitions autorisées. Le paiement (→ 'paid') n'est PAS posable ici : il est
      // réservé au DAF via /payments/mark-paid (SoD + facture conforme exigée là-bas).
      if (!canTransition(loaded.status, status))
        return c.json({ error: `Transition ${loaded.status} → ${status} interdite` }, 400);

      const updated = await service.updateStatus(loaded.id, status);
      if (!updated) return c.json({ error: 'Not found' }, 404);
      return c.json(updated, 200);
    },
  );

  // Commercial accepts their VALIDATED statement (explicit agreement → accepted).
  // SANS facture : la facture se dépose PLUS TARD (sur 'approved', après le 2e contrôle du
  // DAF) pour n'être émise — définitive — qu'une fois tout figé. Seul l'IBAN/BIC est exigé ici.
  router.patch('/:id/accept', requireCommercial, loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    if (loaded.status !== 'validated')
      return c.json({ error: 'Seul un relevé validé peut être accepté' }, 400);
    // IBAN obligatoire (le BIC ne l'est PAS : virement SEPA IBAN-only depuis 2016, et notre
    // fichier omet la balise CdtrAgt quand le BIC manque — cf. sepa.ts). Sans IBAN, pas de virement.
    // Entité juridique (billing_name) obligatoire : c'est le créditeur du virement + l'émetteur
    // de la facture. Sans elle, on ne peut ni virer ni identifier qui facture.
    const billing = await billingRepo.findByCrmuser(loaded.commercialId);
    if (!billing?.iban)
      return c.json({ error: 'Renseignez votre IBAN avant d\'accepter le relevé' }, 400);
    if (!billing?.billingName || billing.billingName.trim() === '')
      return c.json({ error: 'Renseignez votre entité juridique avant d\'accepter le relevé' }, 400);
    const updated = await service.updateStatus(loaded.id, 'accepted');
    // Nouvelle étape (2e contrôle DAF) → coches « vérifié » réinitialisées : le DAF re-vérifie.
    await service.resetReviewed(loaded.id);
    return c.json(updated, 200);
  });

  // Commercial refuse son relevé VALIDÉ → contested[commercial]. Refus DÉTAILLÉ possible :
  // `lines` = contestations ligne à ligne (montant proposé + motif). On exige au moins un
  // motif global OU une ligne contestée. Le manager revalide ensuite (→ validated, re-accept).
  router.patch(
    '/:id/refuse',
    zValidator('json', z.object({
      comment: z.string().optional(),
      lines:   z.array(z.object({
        itemId:  z.number().int().positive(),
        amount:  z.number().finite(),
        comment: z.string().min(1),
      })).optional(),
    })),
    requireCommercial,
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (loaded.status !== 'validated')
        return c.json({ error: 'Seul un relevé validé peut être refusé' }, 400);
      const { comment, lines = [] } = c.req.valid('json');
      const note = comment?.trim() || '';
      if (!note && lines.length === 0)
        return c.json({ error: 'Indiquez un motif ou contestez au moins une ligne' }, 400);
      // Motif global du bandeau : le commentaire, sinon un résumé du nombre de lignes.
      const global = note || `${lines.length} ligne(s) contestée(s)`;
      const ok = await service.refuse(loaded.id, global, 'commercial', 'validated', lines);
      if (!ok) return c.json({ error: 'Transition impossible' }, 409);
      return c.json(await service.findById(loaded.id), 200);
    },
  );

  // Manager revalide un relevé contesté → route selon l'ORIGINE : refus commercial →
  // 'validated' (re-accept) ; refus DAF → 'accepted' DIRECT (commercial non re-sollicité).
  router.patch('/:id/revalidate', requirePermission(PERM.STATEMENTS), loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    if (loaded.status !== 'contested')
      return c.json({ error: 'Seul un relevé contesté peut être revalidé' }, 400);
    const updated = await service.revalidate(loaded.id);
    if (!updated) return c.json({ error: 'Transition impossible' }, 409);
    return c.json(updated, 200);
  });

  // ── 2e contrôle DAF (accepted → approved | contested[daf]) ────────────────────
  // Réservé au DAF (canPay, SoD). GO → approved (le commercial dépose alors sa facture) ;
  // NO-GO → contested[daf] (un manager corrige puis revalide vers 'accepted', sans le commercial).
  router.patch('/:id/approve', requirePermission(PERM.CONTROL), loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    if (loaded.status !== 'accepted')
      return c.json({ error: 'Seul un relevé accepté peut être validé au 2e contrôle' }, 400);
    if (!(await service.approve(loaded.id))) return c.json({ error: 'Transition impossible' }, 409);
    return c.json(await service.findById(loaded.id), 200);
  });

  router.patch(
    '/:id/daf-refuse',
    zValidator('json', z.object({
      comment: z.string().optional(),
      lines:   z.array(z.object({
        itemId:  z.number().int().positive(),
        amount:  z.number().finite(),
        comment: z.string().min(1),
      })).optional(),
    })),
    requirePermission(PERM.CONTROL),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (loaded.status !== 'accepted')
        return c.json({ error: 'Seul un relevé accepté peut être refusé au 2e contrôle' }, 400);
      const { comment, lines = [] } = c.req.valid('json');
      const note = comment?.trim() || '';
      if (!note && lines.length === 0)
        return c.json({ error: 'Indiquez un motif ou contestez au moins une ligne' }, 400);
      const global = note || `${lines.length} ligne(s) contestée(s)`;
      if (!(await service.refuse(loaded.id, global, 'daf', 'accepted', lines)))
        return c.json({ error: 'Transition impossible' }, 409);
      return c.json(await service.findById(loaded.id), 200);
    },
  );

  // ── Fee items (admin only) ────────────────────────────────────────────────

  router.post(
    '/:id/fee-items',
    zValidator('json', z.object({ label: z.string().min(1), amount: z.number().finite() })),
    requirePermission(PERM.STATEMENTS),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (!isEditable(loaded.status))
        return c.json({ error: "On ne peut ajouter une ligne qu'à un relevé à valider ou contesté" }, 400);
      const { label, amount } = c.req.valid('json');
      const item = await service.addFeeItem(loaded.id, { type: 'manual', label, amount });
      return c.json(item, 201);
    },
  );

  // Manager supprime une ligne (relevé à valider / contesté). Le devis correspondant
  // redevient « en attente » (live) et pourra être capté à une prochaine génération.
  router.delete('/:id/fee-items/:itemId', requirePermission(PERM.STATEMENTS), loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    if (!isEditable(loaded.status))
      return c.json({ error: "On ne peut supprimer une ligne que d'un relevé à valider ou contesté" }, 400);
    const ok = await service.deleteFeeItem(loaded.id, Number(c.req.param('itemId')));
    if (!ok) return c.json({ error: 'Not found' }, 404);
    return c.body(null, 204);
  });

  // Admin overrides a fee line amount with a justification — generated only.
  router.patch(
    '/:id/fee-items/:itemId',
    zValidator('json', z.object({ amount: z.number().finite(), comment: z.string().min(1) })),
    requirePermission(PERM.STATEMENTS),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (!isEditable(loaded.status))
        return c.json({ error: "Seules les lignes d'un relevé à valider ou contesté sont modifiables" }, 400);
      const { amount, comment } = c.req.valid('json');
      const item = await service.editFeeItem(loaded.id, Number(c.req.param('itemId')), amount, comment);
      if (!item) return c.json({ error: 'Not found' }, 404);
      return c.json(item, 200);
    },
  );

  // Aide à la revue : coche « lu/vérifié » sur une ligne (indicatif, n'affecte ni le montant
  // ni le total). Posée par le MANAGER (à valider/contesté) OU le FEE CONTROLLER (2e contrôle).
  router.patch(
    '/:id/fee-items/:itemId/reviewed',
    zValidator('json', z.object({ reviewed: z.boolean() })),
    requireAnyPermission(PERM.STATEMENTS, PERM.CONTROL),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      const { reviewed } = c.req.valid('json');
      const item = await service.setFeeItemReviewed(loaded.id, Number(c.req.param('itemId')), reviewed);
      if (!item) return c.json({ error: 'Not found' }, 404);
      return c.json(item, 200);
    },
  );

  // ── Invoice ──────────────────────────────────────────────────────────────

  // Sert le fichier facture stocké (admin ou propriétaire du relevé).
  // ?pending=1 : sert le fichier RECALÉ en attente de contrôle DAF (pour qu'il le consulte
  // avant de débloquer), sinon la facture officielle déposée.
  router.get('/:id/invoice', loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    const path = c.req.query('pending') === '1' ? loaded.pendingInvoicePath : loaded.invoicePath;
    if (!path) return c.json({ error: 'Aucune facture déposée' }, 404);
    const file = await invoiceBackend.retrieve(path);
    if (!file) return c.json({ error: 'Fichier introuvable' }, 404);
    const name = path.split('/').pop() ?? 'facture.pdf';
    return c.body(file.stream, 200, {
      'Content-Type':        file.contentType,
      'Content-Disposition': `inline; filename="${name}"`,
    });
  });

  // Upload de la facture (non-admin only).
  router.post('/:id/invoice', requireCommercial, loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    // UNIQUEMENT sur un relevé `approved` : la facture est DÉFINITIVE et ne se dépose donc
    // qu'APRÈS le 2e contrôle du DAF (tout est figé). Une fois exportée (paying), plus de
    // re-upload possible — sinon on pourrait remplacer la facture / re-figer vatEligible.
    if (loaded.status !== 'approved')
      return c.json({ error: "La facture ne peut être déposée qu'après la validation du contrôle de gestion (relevé « approuvé »)" }, 400);

    const formData = await c.req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) return c.json({ error: 'Fichier manquant' }, 400);

    const storedPath = await invoiceBackend.store(loaded.id, file);
    // Lignes attendues = celles du relevé : chaque ligne est retrouvée par
    // ID DE DEVIS + montant (plus de libellé), en plus des totaux/SIREN/n° TVA.
    // vatEligible (depuis les infos de facturation du payé) : un non-assujetti
    // (293 B) facture en HT seul → on n'exige pas de TTC. Défaut = assujetti.
    const billing = await billingRepo.findByCrmuser(loaded.commercialId);
    const vatEligible = billing?.vatEligible ?? true;
    const expected = {
      totalHt:     loaded.total,
      lines:       loaded.items.map(it => ({ dealProjectId: it.dealProjectId, amountHt: it.amount, label: it.label })),
      vatEligible,
    };
    const ocr = await invoiceBackend.analyze(storedPath, expected);
    if (!ocr.match) {
      // Facture recalée : on GARE le fichier (au lieu de le jeter) + le diff OCR, pour que le
      // DAF puisse la débloquer manuellement (bypass OCR) si elle est en réalité correcte. Le
      // commercial voit le MÊME 422 + diff qu'avant — son parcours est inchangé.
      await service.setPendingInvoice(loaded.id, storedPath, ocr);
      return c.json({ error: 'Facture non conforme', ocr }, 422);
    }

    // Dépôt OK → on FIGE le statut TVA sur le relevé : la facture a été émise et
    // OCR-vérifiée selon ce statut, le paiement devra le suivre (plus de live).
    const updated = await service.updateInvoicePath(loaded.id, storedPath, vatEligible);
    return c.json({ ...updated, ocr }, 200);
  });

  // DAF débloque une facture recalée par l'OCR (bypass) : promeut le fichier garé en facture
  // officielle. Permission fees.control (2e contrôle) ; motif obligatoire → tracé en audit
  // par auditMiddleware. Le statut TVA est figé comme un dépôt normal.
  router.post(
    '/:id/invoice/force-validate',
    zValidator('json', z.object({ reason: z.string().min(1) })),
    requirePermission(PERM.CONTROL),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (loaded.status !== 'approved')
        return c.json({ error: 'La facture ne peut être débloquée que sur un relevé approuvé (après validation du contrôle de gestion)' }, 400);
      if (!loaded.pendingInvoicePath)
        return c.json({ error: 'Aucune facture en attente de contrôle sur ce relevé' }, 400);
      const billing = await billingRepo.findByCrmuser(loaded.commercialId);
      const vatEligible = billing?.vatEligible ?? true;
      const updated = await service.forceValidateInvoice(loaded.id, vatEligible);
      if (!updated) return c.json({ error: 'Not found' }, 404);
      return c.json(updated, 200);
    },
  );

  // Contrôle de gestion VALIDE la facture déposée (dernière garde avant export SEPA). Le relevé
  // reste `approved` ; c'est `invoice_reviewed_at` qui le rend exportable. Permission fees.control.
  router.post('/:id/invoice/approve', requirePermission(PERM.CONTROL), loadStatement, async (c) => {
    const loaded = c.get('statement')!;
    if (loaded.status !== 'approved' || !loaded.invoicePath)
      return c.json({ error: 'Aucune facture déposée à valider sur ce relevé' }, 400);
    if (loaded.invoiceReviewedAt)
      return c.json({ error: 'Facture déjà validée' }, 400);
    const updated = await service.reviewInvoice(loaded.id);
    if (!updated) return c.json({ error: 'Not found' }, 404);
    return c.json(await service.findById(loaded.id), 200);
  });

  // Contrôle de gestion REJETTE la facture déposée : efface le fichier (le relevé reste
  // `approved` → le commercial re-dépose) + motif optionnel. Permission fees.control.
  router.post(
    '/:id/invoice/reject',
    zValidator('json', z.object({ comment: z.string().optional() })),
    requirePermission(PERM.CONTROL),
    loadStatement,
    async (c) => {
      const loaded = c.get('statement')!;
      if (loaded.status !== 'approved' || !loaded.invoicePath)
        return c.json({ error: 'Aucune facture déposée à rejeter sur ce relevé' }, 400);
      const updated = await service.rejectInvoice(loaded.id, c.req.valid('json').comment ?? null);
      if (!updated) return c.json({ error: 'Not found' }, 404);
      return c.json(await service.findById(loaded.id), 200);
    },
  );

  return router;
}
