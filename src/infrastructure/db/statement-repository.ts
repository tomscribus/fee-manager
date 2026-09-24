import { eq, inArray, and, gte, lte, desc, sql, isNotNull, type SQL } from 'drizzle-orm';
import { toCents, fromCents } from '../../lib/money';
import type { Db } from './client';
import { deleteById } from './repo-helpers';
import { commissionStatements, feeItems, type RulesDetailEntry } from './schema';
import type { StatementStatus } from '../../domain/statement-status';

export type { StatementStatus };   // ré-export : la source unique vit dans le domaine

export type FeeItemInput = {
  type: 'rule_commission' | 'manual';
  label: string;
  dealProjectId?: number;
  crmProjectId?: number;     // id du PROJET CRM (dealProjectId = id du DEVIS)
  dealName?: string;
  amount: number;
  computedAmount?: number;   // montant moteur d'origine (défaut = amount)
  totalTtc?: number;         // TTC du devis (info), affiché dans le détail
  payable?: boolean;         // false = ligne consommée (≤0) : dédupliquée mais cachée. Défaut true.
  rulesDetail?: RulesDetailEntry[];
  quoteRef?: string;
  quoteDate?: string;
  installDate?: string;
  installDateKind?: 'pose' | 'mairie' | 'acompte';
  contactId?: number;
  contactName?: string;
  categories?: string[];
};

export type Statement = typeof commissionStatements.$inferSelect;
export type FeeItem   = typeof feeItems.$inferSelect;

export type StatementWithItems = Statement & { items: FeeItem[] };
export type StatementSummary  = Statement & { items: FeeItem[]; itemCount: number; categories: string[]; minInstallDate: string | null; maxInstallDate: string | null };

// A persisted commission line in the ledger: the fee item + its statement's
// status and owner.
export type LedgerRow = FeeItem & {
  statementStatus: StatementStatus;
  commercialId:    number;
  commercialName:  string;
  idAffiliate:     number;
};

// leftJoin yields one row per (statement, item); the item is null when a
// statement has none. Keep the non-null items — and seulement les PAYABLES : les
// lignes « consommées » (payable=false, devis traité à commission ≤ 0) sont des
// marqueurs de déduplication, jamais affichées dans le relevé.
function collectItems(rows: { item: FeeItem | null }[]): FeeItem[] {
  return rows.flatMap(r => (r.item && r.item.payable ? [r.item] : []));
}

export class StatementRepository {
  constructor(private readonly db: Db) {}

  // Ids de DEVIS (le champ `dealProjectId` stocke en réalité l'id_prestation, pas le projet)
  // d'un lot de relevés → envoyés au CRM au paiement, qui remonte au projet pour poser
  // fee_status='paid'. On inclut TOUTES les lignes — payables ET consommées (≤0) : un devis à
  // 0 traité et payé doit aussi être « soldé » côté CRM, sinon il réapparaît dans le feed après
  // une purge des relevés (la consommation locale ne survit pas à une purge).
  async estimateIdsForStatements(statementIds: number[]): Promise<number[]> {
    if (statementIds.length === 0) return [];
    const rows = await this.db
      .selectDistinct({ projectId: feeItems.dealProjectId })
      .from(feeItems)
      .where(and(
        inArray(feeItems.statementId, statementIds),
        isNotNull(feeItems.dealProjectId),
      ));
    return rows.map(r => r.projectId).filter((id): id is number => id != null);
  }

  async findByCommercialId(commercialId: number): Promise<StatementWithItems[]> {
    const rows = await this.db
      .select({ statement: commissionStatements, item: feeItems })
      .from(commissionStatements)
      .leftJoin(feeItems, eq(feeItems.statementId, commissionStatements.id))
      .where(eq(commissionStatements.commercialId, commercialId));

    const map = new Map<number, StatementWithItems>();
    for (const { statement, item } of rows) {
      if (!map.has(statement.id)) map.set(statement.id, { ...statement, items: [] });
      if (item && item.payable) map.get(statement.id)!.items.push(item);   // lignes consommées exclues
    }
    return [...map.values()];
  }

  async findAll(): Promise<StatementSummary[]> {
    const [rows, catRows] = await Promise.all([
      this.db
        .select({
          id:             commissionStatements.id,
          commercialId:   commissionStatements.commercialId,
          commercialName: commissionStatements.commercialName,
          idAffiliate:    commissionStatements.idAffiliate,
          status:         commissionStatements.status,
          disputeComment: commissionStatements.disputeComment,
          contestedBy:    commissionStatements.contestedBy,
          invoicePath:    commissionStatements.invoicePath,
          invoiceReviewedAt: commissionStatements.invoiceReviewedAt,
          pendingInvoicePath: commissionStatements.pendingInvoicePath,
          pendingOcr:     commissionStatements.pendingOcr,
          vatEligible:    commissionStatements.vatEligible,
          sepaBatchId:    commissionStatements.sepaBatchId,
          sepaAt:         commissionStatements.sepaAt,
          sepaPayer:      commissionStatements.sepaPayer,
          total:          commissionStatements.total,
          closingMonth:   commissionStatements.closingMonth,
          createdAt:      commissionStatements.createdAt,
          itemCount:      sql<number>`count(${feeItems.id})`.as('item_count'),
          // Période réelle du relevé = du plus ancien au plus récent des dates de POSE
          // (lignes payables). ISO 'YYYY-MM-DD' → MIN/MAX lexicographique = chronologique.
          minInstallDate: sql<string | null>`min(${feeItems.installDate})`.as('min_install_date'),
          maxInstallDate: sql<string | null>`max(${feeItems.installDate})`.as('max_install_date'),
        })
        .from(commissionStatements)
        // jointure sur les lignes PAYABLES uniquement → le compte ignore les consommées
        // (le relevé reste listé même s'il n'a que des lignes consommées).
        .leftJoin(feeItems, and(eq(feeItems.statementId, commissionStatements.id), eq(feeItems.payable, true)))
        .groupBy(commissionStatements.id),
      this.db
        .select({ statementId: feeItems.statementId, categories: feeItems.categories })
        .from(feeItems)
        .where(eq(feeItems.payable, true)),
    ]);

    const catMap = new Map<number, Set<string>>();
    for (const row of catRows) {
      if (!catMap.has(row.statementId)) catMap.set(row.statementId, new Set());
      for (const cat of row.categories ?? []) catMap.get(row.statementId)!.add(cat);
    }

    return rows.map(r => ({ ...r, items: [], categories: [...(catMap.get(r.id) ?? [])] }));
  }

  async findById(id: number): Promise<StatementWithItems | null> {
    return this.loadOneWithItems(eq(commissionStatements.id, id));
  }

  // The statement currently VISIBLE to the commercial: validated, contested or
  // accepted (generated are admin-only/hidden; paid ones are history). At most
  // one at a time.
  async findVisibleForCommercial(commercialId: number): Promise<StatementWithItems | null> {
    // Au plus un relevé visible à la fois ; si plusieurs matchent (ex. un contested
    // résiduel à côté d'un validated), on prend le plus récent de façon déterministe
    // (un LIMIT sur la requête jointe tronquerait les lignes → on cible l'id d'abord).
    const [head] = await this.db
      .select({ id: commissionStatements.id })
      .from(commissionStatements)
      .where(and(
        eq(commissionStatements.commercialId, commercialId),
        // 'approved' inclus : le commercial y dépose sa facture définitive (après le GO du DAF).
        inArray(commissionStatements.status, ['validated', 'contested', 'accepted', 'approved']),
      ))
      .orderBy(desc(commissionStatements.id))
      .limit(1);
    return head ? this.loadOneWithItems(eq(commissionStatements.id, head.id)) : null;
  }

  // The commercial's current OPEN statement on the admin side: to-validate
  // (generated) OR refused (contested). While one exists, regenerating is a no-op
  // (no parallel statement is created alongside an in-progress/disputed one).
  // Relevé « ouvert » (generated/contested). Clôture mensuelle : si `closingMonth` est fourni,
  // on scope AU MOIS (juillet et août sont indépendants → août n'est pas bloqué par juillet
  // ouvert). Omis = n'importe quel relevé ouvert du commercial (nettoyage d'orphelin, legacy).
  async findOpenStatementForCommercial(commercialId: number, closingMonth?: string | null): Promise<StatementWithItems | null> {
    const conds: SQL[] = [
      eq(commissionStatements.commercialId, commercialId),
      inArray(commissionStatements.status, ['generated', 'contested']),
    ];
    if (closingMonth !== undefined) {
      // ifnull('') pour matcher aussi les relevés sans mois (borne cumulative non bornée).
      conds.push(sql`ifnull(${commissionStatements.closingMonth}, '') = ${closingMonth ?? ''}`);
    }
    const [head] = await this.db
      .select({ id: commissionStatements.id })
      .from(commissionStatements)
      .where(and(...conds))
      .orderBy(desc(commissionStatements.id))
      .limit(1);
    return head ? this.loadOneWithItems(eq(commissionStatements.id, head.id)) : null;
  }

  // Loads a single statement with its fee items (one row per item via leftJoin).
  private async loadOneWithItems(where: SQL): Promise<StatementWithItems | null> {
    const rows = await this.db
      .select({ statement: commissionStatements, item: feeItems })
      .from(commissionStatements)
      .leftJoin(feeItems, eq(feeItems.statementId, commissionStatements.id))
      .where(where);

    if (rows.length === 0) return null;
    return { ...rows[0].statement, items: collectItems(rows) };
  }

  // Admin edits a fee line: overrides the amount and records the justification,
  // keeping the original engine value (set on creation) intact. Scoped to the
  // statement so an itemId from ANOTHER statement can't be touched via a crafted URL.
  // Coche « lu/vérifié » (aide à la revue admin). N'affecte pas le total.
  async setFeeItemReviewed(statementId: number, itemId: number, reviewed: boolean): Promise<FeeItem | null> {
    const [item] = await this.db
      .update(feeItems)
      .set({ reviewed })
      .where(and(eq(feeItems.id, itemId), eq(feeItems.statementId, statementId)))
      .returning();
    return item ?? null;
  }

  async editFeeItem(statementId: number, itemId: number, amount: number, comment: string): Promise<FeeItem | null> {
    const [item] = await this.db
      .update(feeItems)
      .set({ amount, adjustmentComment: comment })
      .where(and(eq(feeItems.id, itemId), eq(feeItems.statementId, statementId)))
      .returning();
    if (!item) return null;
    await this.recalcTotal(item.statementId);
    return item;
  }

  // Supprime une ligne (scopée au relevé). Son devis n'étant plus « compté » (getAccounted-
  // ProjectIds interroge fee_items), il RÉAPPARAÎT automatiquement dans le live/en-attente.
  async deleteFeeItem(statementId: number, itemId: number): Promise<boolean> {
    const rows = await this.db
      .delete(feeItems)
      .where(and(eq(feeItems.id, itemId), eq(feeItems.statementId, statementId)))
      .returning({ id: feeItems.id });
    if (rows.length === 0) return false;
    await this.recalcTotal(statementId);
    return true;
  }

  // Projects already on the commercial's statements in the given statuses. For
  // (re)generation we exclude validated/contested/accepted/paid (a deal locked on a
  // validated/refused/accepted/paid statement must not be re-pulled; the generated
  // one is merged into, not replaced); for the ledger's "pending" we exclude every
  // status (a deal already on ANY statement isn't pending).
  async getAccountedProjectIds(
    commercialId: number,
    // Un devis présent sur N'IMPORTE QUEL relevé existant du commercial (tout statut, `generated`
    // inclus) est « compté » → jamais repris dans un autre relevé. Indispensable depuis la clôture
    // mensuelle : plusieurs mois peuvent être ouverts en même temps → sans `generated` ici, un
    // devis de juillet (encore `generated`) serait re-tiré dans le relevé d'août (double-compte).
    statuses: StatementStatus[] = ['generated', 'validated', 'contested', 'accepted', 'approved', 'paying', 'paid'],
  ): Promise<Set<number>> {
    const rows = await this.db
      .select({ dealProjectId: feeItems.dealProjectId })
      .from(feeItems)
      .innerJoin(commissionStatements, eq(feeItems.statementId, commissionStatements.id))
      .where(and(
        eq(commissionStatements.commercialId, commercialId),
        inArray(commissionStatements.status, statuses),
      ));
    return new Set(rows.map(r => r.dealProjectId).filter((id): id is number => id !== null));
  }

  // Persisted commission lines across statements (the ledger), with each line's
  // statement status + owner. Filterable by user and quote-date range.
  async ledgerItems(filters: { commercialId?: number; from?: string; to?: string }): Promise<LedgerRow[]> {
    const conds: SQL[] = [eq(feeItems.payable, true)];   // jamais les lignes consommées
    if (filters.commercialId != null) conds.push(eq(commissionStatements.commercialId, filters.commercialId));
    if (filters.from) conds.push(gte(feeItems.quoteDate, filters.from));
    if (filters.to)   conds.push(lte(feeItems.quoteDate, filters.to));

    const rows = await this.db
      .select({
        item:           feeItems,
        statementStatus: commissionStatements.status,
        commercialId:   commissionStatements.commercialId,
        commercialName: commissionStatements.commercialName,
        idAffiliate:    commissionStatements.idAffiliate,
      })
      .from(feeItems)
      .innerJoin(commissionStatements, eq(feeItems.statementId, commissionStatements.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(feeItems.quoteDate));

    return rows.map(r => ({
      ...r.item,
      statementStatus: r.statementStatus,
      commercialId:    r.commercialId,
      commercialName:  r.commercialName,
      idAffiliate:     r.idAffiliate,
    }));
  }

  async create(
    commercialId: number,
    commercialName: string,
    items: FeeItemInput[],
    idAffiliate = 0,
    closingMonth: string | null = null,   // mois de référence 'YYYY-MM' (borne cumulative), null si non borné
  ): Promise<StatementWithItems> {
    const [statement] = await this.db
      .insert(commissionStatements)
      .values({ commercialId, commercialName, idAffiliate, closingMonth, total: 0, status: 'generated' })
      .returning();

    // Le relevé EXISTE désormais. L'insertion des lignes se fait en plusieurs appels D1
    // séparés (pas de transaction inter-statements) : si un chunk échoue, on SUPPRIME le
    // relevé pour ne pas laisser un orphelin PARTIEL — qui, via l'index unique +
    // findOpenStatementForCommercial, bloquerait toute régénération et perdrait des
    // commissions en silence. (Un échec UNIQUE sur l'insert du relevé ci-dessus remonte
    // AVANT ce try → géré par generateForPerson.) La cascade FK efface les lignes du chunk.
    try {
      let createdItems: FeeItem[] = [];
      if (items.length > 0) {
        createdItems = await this.insertFeeItemsChunked(this.db, statement.id, items);
        // total = somme des lignes DÉJÀ arrondies au centime (≠ round(somme des euros)).
        await this.recalcTotal(statement.id);
      }
      // total exact = somme des CENTIMES des lignes PAYABLES (cohérent avec recalcTotal et
      // l'affichage ; une ligne consommée hors-payable ne doit jamais compter dans le total).
      const payableItems = createdItems.filter(i => i.payable);
      const total = fromCents(payableItems.reduce((s, i) => s + toCents(i.amount), 0));
      return { ...statement, total, items: payableItems };
    } catch (err) {
      await this.delete(statement.id).catch(() => {});   // nettoie l'orphelin, ne masque pas l'erreur
      throw err;
    }
  }

  async updateStatus(id: number, status: StatementStatus): Promise<Statement | null> {
    // Revalider (contested → validated) résout le litige : on efface motif + origine.
    const fields = status === 'validated' ? { status, disputeComment: null, contestedBy: null } : { status };
    const [row] = await this.db
      .update(commissionStatements)
      .set(fields)
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  // Transition CONDITIONNELLE au statut courant (anti-TOCTOU) : ne passe à `to` que
  // si le relevé est ENCORE en `from`. Retourne true si la transition a eu lieu —
  // deux appels concurrents (ex. double mark-paid) → un seul réussit.
  async transition(id: number, from: StatementStatus, to: StatementStatus): Promise<boolean> {
    const fields = to === 'validated' ? { status: to, disputeComment: null, contestedBy: null } : { status: to };
    const rows = await this.db
      .update(commissionStatements)
      .set(fields)
      .where(and(eq(commissionStatements.id, id), eq(commissionStatements.status, from)))
      .returning({ id: commissionStatements.id });
    return rows.length > 0;
  }

  // Export SEPA : bascule ATOMIQUEMENT les relevés `approved` du lot → `paying` en
  // stampant le lot (MsgId + horodatage). Ne touche QUE les `approved` (validés au 2e
  // contrôle DAF, facture déposée) → un relevé déjà `paying`/`paid` n'est jamais ré-exporté
  // (garde-fou double-virement). Retourne les ids réellement basculés (= ceux du fichier).
  async markPaying(ids: number[], batchId: string, at: string, payer?: 'internal' | 'affiliate'): Promise<number[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .update(commissionStatements)
      // `sepaPayer` fige l'entité utilisée → le re-téléchargement reproduit le MÊME débiteur.
      .set({ status: 'paying', sepaBatchId: batchId, sepaAt: at, ...(payer ? { sepaPayer: payer } : {}) })
      .where(and(inArray(commissionStatements.id, ids), eq(commissionStatements.status, 'approved')))
      .returning({ id: commissionStatements.id });
    return rows.map(r => r.id);
  }

  // Annuler l'envoi (lot rejeté par la banque) : `paying` → `approved`, on efface le lot
  // → ré-export propre. Conditionnel sur `paying` (ne défait pas un relevé déjà payé).
  async revertPaying(id: number): Promise<boolean> {
    const rows = await this.db
      .update(commissionStatements)
      .set({ status: 'approved', sepaBatchId: null, sepaAt: null, sepaPayer: null })
      .where(and(eq(commissionStatements.id, id), eq(commissionStatements.status, 'paying')))
      .returning({ id: commissionStatements.id });
    return rows.length > 0;
  }

  // Refus → contested, avec l'ORIGINE (commercial ou daf) qui pilotera la cible de la
  // revalidation. Conditionnel sur `from` (anti-TOCTOU) : commercial refuse depuis
  // 'validated', le DAF (2e contrôle KO) depuis 'accepted'.
  // `lines` (refus commercial) : contestations LIGNE À LIGNE = montant proposé + motif,
  // stockées sur les fee_items ciblés (scopées au relevé pour éviter tout itemId étranger).
  async refuse(
    id: number,
    comment: string,
    by: 'commercial' | 'daf',
    from: StatementStatus,
    lines: { itemId: number; amount: number; comment: string }[] = [],
  ): Promise<boolean> {
    const rows = await this.db
      .update(commissionStatements)
      .set({ status: 'contested', disputeComment: comment, contestedBy: by })
      .where(and(eq(commissionStatements.id, id), eq(commissionStatements.status, from)))
      .returning({ id: commissionStatements.id });
    if (rows.length === 0) return false;   // relevé plus dans `from` → on ne touche pas aux lignes
    // Refus = retour en correction chez le manager : on RÉINITIALISE les coches « vérifié »
    // (la vérification précédente est périmée) → il devra tout re-vérifier avant de revalider.
    await this.db.update(feeItems).set({ reviewed: false }).where(eq(feeItems.statementId, id));
    for (const l of lines) {
      await this.db
        .update(feeItems)
        .set({ disputeAmount: l.amount, disputeComment: l.comment })
        .where(and(eq(feeItems.id, l.itemId), eq(feeItems.statementId, id)));
    }
    return true;
  }

  // Réinitialise les coches « vérifié » de toutes les lignes d'un relevé (nouvelle étape de
  // revue : le manager après refus, ou le DAF au 2e contrôle après acceptation).
  async resetReviewed(statementId: number): Promise<void> {
    await this.db.update(feeItems).set({ reviewed: false }).where(eq(feeItems.statementId, statementId));
  }

  // DAF valide au 2e contrôle : accepted → approved (atomique). Après ce GO, le commercial
  // dépose sa facture DÉFINITIVE (sur 'approved'), puis le DAF exporte le SEPA.
  async approve(id: number): Promise<boolean> {
    const rows = await this.db
      .update(commissionStatements)
      .set({ status: 'approved' })
      .where(and(eq(commissionStatements.id, id), eq(commissionStatements.status, 'accepted')))
      .returning({ id: commissionStatements.id });
    return rows.length > 0;
  }

  // Manager revalide un relevé contesté → route selon l'ORIGINE du refus :
  //   commercial → 'validated' (le commercial re-accepte) ; daf → 'accepted' DIRECT (le
  //   commercial n'est PAS re-sollicité). Efface motif + origine. Conditionnel sur 'contested'.
  async revalidate(id: number): Promise<Statement | null> {
    const st = await this.findById(id);
    if (!st || st.status !== 'contested') return null;
    const target: StatementStatus = st.contestedBy === 'daf' ? 'accepted' : 'validated';
    const [row] = await this.db
      .update(commissionStatements)
      .set({ status: target, disputeComment: null, contestedBy: null })
      .where(and(eq(commissionStatements.id, id), eq(commissionStatements.status, 'contested')))
      .returning();
    if (!row) return null;
    // Litige résolu → on efface les contestations ligne à ligne ET on remet les coches à zéro :
    // le PROCHAIN relecteur (le commercial re-accepte, ou le fee controller au 2e contrôle après
    // un retour daf) doit repartir d'une revue vierge, pas hériter des coches de l'étape précédente.
    await this.db.update(feeItems).set({ disputeAmount: null, disputeComment: null, reviewed: false }).where(eq(feeItems.statementId, id));
    return row;
  }

  async updateInvoicePath(id: number, invoicePath: string, vatEligible?: boolean): Promise<Statement | null> {
    // vatEligible fourni = on FIGE le statut TVA au dépôt de la facture (sinon inchangé).
    // Une facture conforme SUPERSÈDE toute facture recalée en attente (efface le pending).
    // invoiceReviewedAt remis à null : un (re)dépôt de facture EXIGE une nouvelle revue du DAF.
    const clearPending = { pendingInvoicePath: null, pendingOcr: null, invoiceReviewedAt: null };
    const fields = vatEligible === undefined
      ? { invoicePath, ...clearPending }
      : { invoicePath, vatEligible, ...clearPending };
    const [row] = await this.db
      .update(commissionStatements)
      .set(fields)
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  // Contrôle de gestion VALIDE la facture déposée (OCR-conforme) → horodatage → exportable.
  async reviewInvoice(id: number): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({ invoiceReviewedAt: new Date().toISOString() })
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  // Contrôle de gestion REJETTE la facture déposée : on efface le fichier officiel et la revue
  // (le relevé reste `approved` → le commercial re-dépose), avec un motif tracé en commentaire.
  async rejectInvoice(id: number, comment: string | null): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({ invoicePath: null, invoiceReviewedAt: null, disputeComment: comment ?? null })
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  // Facture recalée par l'OCR : on GARE le fichier (chemin + diff) au lieu de le jeter,
  // pour que le DAF puisse la débloquer manuellement. N'affecte PAS invoicePath : le relevé
  // reste sans facture officielle tant que le DAF n'a pas validé.
  async setPendingInvoice(id: number, pendingInvoicePath: string, pendingOcr: unknown): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({ pendingInvoicePath, pendingOcr })
      .where(eq(commissionStatements.id, id))
      .returning();
    return row ?? null;
  }

  // DAF débloque une facture recalée (bypass OCR) : promeut le fichier garé en facture
  // officielle et FIGE le statut TVA. Conditionnel (validated + pending présent) → pas de
  // promotion d'un relevé sans facture en attente ni d'un relevé déjà accepté/payé.
  async forceValidateInvoice(id: number, vatEligible: boolean): Promise<Statement | null> {
    const [row] = await this.db
      .update(commissionStatements)
      .set({
        invoicePath:        sql`${commissionStatements.pendingInvoicePath}`,
        vatEligible,
        pendingInvoicePath: null,
        pendingOcr:         null,
        // Le déblocage manuel EST une revue de la facture par le contrôle de gestion → exportable.
        invoiceReviewedAt:  new Date().toISOString(),
      })
      .where(and(
        eq(commissionStatements.id, id),
        eq(commissionStatements.status, 'approved'),
        isNotNull(commissionStatements.pendingInvoicePath),
      ))
      .returning();
    return row ?? null;
  }

  async addFeeItem(statementId: number, input: FeeItemInput): Promise<FeeItem> {
    const [item] = await this.db.insert(feeItems).values(this.toRow(statementId, input)).returning();
    await this.recalcTotal(statementId);
    return item;
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  // Plafond de variables SQL par requête D1 (effectif observé ~90, < 100 nominal). Marge
  // volontaire. La taille de chunk se DÉRIVE du nombre réel de colonnes liées par toRow
  // (cf. insertFeeItemsChunked) → ajouter/retirer une colonne ré-ajuste le chunk TOUT
  // SEUL ; plus de compteur en dur à resynchroniser (c'était la cause du 500 en #3).
  private static readonly D1_MAX_VARS = 90;

  private async insertFeeItemsChunked(db: Db, statementId: number, items: FeeItemInput[]): Promise<FeeItem[]> {
    if (items.length === 0) return [];
    const rows = items.map(i => this.toRow(statementId, i));
    // variables par ligne = nombre de colonnes que toRow produit réellement (auto).
    const colsPerRow = Object.keys(rows[0]).length;
    const chunkSize  = Math.max(1, Math.floor(StatementRepository.D1_MAX_VARS / colsPerRow));
    const result: FeeItem[] = [];
    for (let i = 0; i < rows.length; i += chunkSize) {
      const inserted = await db.insert(feeItems).values(rows.slice(i, i + chunkSize)).returning();
      result.push(...inserted);
    }
    return result;
  }

  private toRow(statementId: number, i: FeeItemInput) {
    return {
      statementId,
      type:              i.type,
      label:             i.label,
      dealProjectId:     i.dealProjectId ?? null,
      crmProjectId:      i.crmProjectId ?? null,
      dealName:          i.dealName ?? null,
      amount:            i.amount,
      computedAmount:    i.computedAmount ?? i.amount,
      totalTtc:          i.totalTtc ?? null,
      payable:           i.payable ?? true,
      adjustmentComment: null,
      rulesDetail:       i.rulesDetail ?? null,
      quoteRef:          i.quoteRef ?? null,
      quoteDate:         i.quoteDate ?? null,
      installDate:       i.installDate ?? null,
      installDateKind:   i.installDateKind ?? null,
      contactId:         i.contactId ?? null,
      contactName:       i.contactName ?? null,
      categories:        i.categories ?? null,
    };
  }

  private async recalcTotal(statementId: number): Promise<void> {
    // Ne somme que les lignes PAYABLES : une ligne « consommée » (payable=0, cachée de
    // l'affichage) ne doit pas compter dans le total ni donc dans le montant SEPA — sinon
    // le total diverge des lignes visibles dès qu'une ligne consommée est éditée non-nulle.
    await this.db
      .update(commissionStatements)
      .set({ total: sql<number>`(select coalesce(sum(${feeItems.amount}), 0) from ${feeItems} where ${feeItems.statementId} = ${statementId} and ${feeItems.payable} = 1)` })
      .where(eq(commissionStatements.id, statementId));
  }

  async delete(id: number): Promise<boolean> {
    return deleteById(this.db, commissionStatements, commissionStatements.id, id);
  }

  // Purge dédiée (outil pilote) : supprime EXPLICITEMENT les fees puis le relevé — quel
  // que soit le statut — sans dépendre du cascade FK. Renvoie null si le relevé n'existe
  // pas, sinon le nombre de fees supprimées.
  async purge(id: number): Promise<{ feesDeleted: number } | null> {
    const [row] = await this.db
      .select({ id: commissionStatements.id })
      .from(commissionStatements)
      .where(eq(commissionStatements.id, id));
    if (!row) return null;
    const deletedFees = await this.db
      .delete(feeItems)
      .where(eq(feeItems.statementId, id))
      .returning({ id: feeItems.id });
    await this.db.delete(commissionStatements).where(eq(commissionStatements.id, id));
    return { feesDeleted: deletedFees.length };
  }
}
