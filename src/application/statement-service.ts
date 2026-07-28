import type { StatementRepository, StatementWithItems, FeeItemInput, StatementStatus } from '../infrastructure/db/statement-repository';
import type { DataSourceRepository } from '../infrastructure/db/data-source-repository';
import { type CommissionEngine, estimateLabel } from './commission-engine';
import type { Identity } from '../middleware/auth';

// CRM dates can be the MySQL zero-date ('0000-00-00…') on old records, which
// renders as "Invalid Date" in the UI — treat those (and non-strings) as absent.
function cleanDate(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' && !v.startsWith('0000-00-00') ? v : undefined;
}

export class StatementService {
  constructor(
    private readonly statementRepo:  StatementRepository,
    private readonly dataSourceRepo: DataSourceRepository,
    private readonly engine:         CommissionEngine,
  ) {}

  // Feed unifié : UNE seule datasource (pivot `crmuser_id`). Le CRM résout la
  // population — interne / propriétaire d'agence (toutes ses zones) / membre
  // (vide) — et tague chaque devis `feed_scope`. Les rule_sets se sélectionnent
  // ensuite via une condition sur `feed_scope`. Plus de rôle ni de feed séparé.
  private async resolveFeed(crmuserId: number): Promise<{ url: string; dataSourceId: number } | null> {
    // Jamais interroger le CRM avec un id 0/invalide (le filtre serait ignoré et
    // pourrait renvoyer les devis de tout le monde).
    if (!Number.isInteger(crmuserId) || crmuserId <= 0) return null;
    const sources = await this.dataSourceRepo.findAll();
    const source  = sources.find(s => s.roleFilters.some(f => f.urlParam === 'crmuser_id')) ?? sources[0];
    if (!source) return null;
    const param = source.roleFilters.find(f => f.urlParam === 'crmuser_id')?.urlParam ?? 'crmuser_id';
    const url = new URL(source.url);
    url.searchParams.set(param, String(crmuserId));
    url.searchParams.set('per_page', '200');
    return { url: url.toString(), dataSourceId: source.id };
  }

  private async computeLiveItems(
    crmuserId: number,
    excludeStatuses?: StatementStatus[],
  ): Promise<FeeItemInput[]> {
    const [accountedIds, feed] = await Promise.all([
      this.statementRepo.getAccountedProjectIds(crmuserId, excludeStatuses),
      this.resolveFeed(crmuserId),
    ]);
    if (!feed) return [];
    const items = await this.engine.run(feed.url, feed.dataSourceId);
    return items
      // On garde les devis déjà couverts par une règle même à commission 0 (le moteur
      // les « consomme ») : ils deviendront des lignes payable=false (cachées) pour ne
      // PAS réapparaître au cycle suivant. On exclut juste les devis déjà comptés.
      .filter(item => {
        const estimateId = item.data['id'] as number | undefined;
        return estimateId == null || !accountedIds.has(estimateId);
      })
      .map(item => {
        const estimateId   = item.data['id'] as number | undefined;
        const estimateName = String(item.data['name'] ?? item.data['id'] ?? '');
        // Libellé lisible « Catégorie · Offre · Puissance » (ex. « PV · Offre Groupe Verlaine ·
        // 7 kWc ») au lieu du n° de devis ; le n° reste visible via dealProjectId.
        return {
          type:          'rule_commission' as const,
          label:         estimateLabel(item.data) || estimateName || `Devis #${estimateId}`,
          dealProjectId: estimateId,
          crmProjectId:  (item.data['project_id'] as number | undefined) ?? undefined,
          dealName:      estimateName,
          amount:         item.amount,
          computedAmount: item.amount,
          totalTtc:      (item.data['total_ttc'] as number | undefined) ?? undefined,
          payable:        item.amount > 0,   // 0 = consommé (caché) ; >0 = ligne payable
          rulesDetail:    item.rules,
          quoteRef:      (item.data['quote_ref'] as string | undefined) ?? undefined,
          quoteDate:     cleanDate(item.data['quote_date']),
          installDate:   cleanDate(item.data['installation_date']),
          contactId:     (item.data['contact_id'] as number | undefined) ?? undefined,
          categories:    item.categories,
        };
      });
  }

  // What the commercial/affilié is allowed to SEE: their validated or accepted
  // statement (or null). No live computation — generated statements are
  // admin-only and stay invisible until the admin validates them.
  async visibleStatement(identity: Identity): Promise<StatementWithItems | null> {
    return this.statementRepo.findVisibleForCommercial(identity.id);
  }

  // Admin génère le relevé d'une personne à partir du feed unifié (clé =
  // crmuser_id). Le CRM décide de la population : un membre d'agence renvoie un
  // feed vide → pas de relevé (couvert par l'agence). Les devis déjà sur un relevé
  // validé / refusé / accepté / payé sont exclus (jamais deux fois).
  //
  // GÉNÉRER FIGE LE RELEVÉ. Un relevé « à valider » est le plan de travail de
  // l'admin (lignes ajustées, commentaires, vérification en cours) : générer ne
  // doit JAMAIS le modifier — sinon l'admin validerait autre chose que ce qu'il a
  // relu. Donc si un relevé `generated` existe déjà, on le renvoie tel quel (no-op,
  // sûr au re-clic comme au cron). Les nouvelles commissions apparues entre-temps
  // seront captées au CYCLE SUIVANT : une fois ce relevé validé/accepté, ses devis
  // deviennent « comptés » et une prochaine génération en crée un nouveau ne
  // contenant que les devis non encore couverts.
  //
  // Pour repartir d'un calcul neuf, l'admin supprime explicitement le relevé en
  // cours puis régénère (action volontaire, jamais accidentelle).
  async generateForPerson(crmuserId: number, name: string, idAffiliate = 0): Promise<StatementWithItems | null> {
    // Un relevé en cours (à valider OU refusé) = travail admin figé : on n'en crée
    // pas un second à côté. Les nouvelles commissions seront captées au cycle suivant.
    const existing = await this.statementRepo.findOpenStatementForCommercial(crmuserId);
    if (existing) return existing;

    const liveItems = await this.computeLiveItems(crmuserId);
    // Pas de commission PAYABLE → pas de relevé (évite les relevés vides). Un devis
    // « consommé » seul (commission ≤ 0, sans aucune ligne payable à côté) n'est donc
    // pas persisté : il attendra un cycle où la personne a au moins une vraie commission.
    if (!liveItems.some(i => i.payable !== false)) return null;
    try {
      return await this.statementRepo.create(crmuserId, name, liveItems, idAffiliate);
    } catch (err) {
      // Course : une génération concurrente (re-clic, cron qui chevauche) a créé le
      // relevé ouvert entre notre check (l.98) et notre insert. L'index unique partiel
      // l'a bloqué → on renvoie le gagnant (idempotent, AUCUN doublon ni double-compte).
      if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) {
        const winner = await this.statementRepo.findOpenStatementForCommercial(crmuserId);
        if (winner) return winner;
      }
      throw err;
    }
  }

  // Génère un LOT de relevés côté serveur, avec concurrence interne (le crm-client
  // a son propre sémaphore qui borne les appels CRM). Évite au navigateur d'envoyer
  // ~99 requêtes : il en envoie quelques-unes (chunks) et le worker fait le travail.
  async generateBatch(
    targets: { crmuserId: number; name: string; idAffiliate?: number }[],
    concurrency = 8,
  ): Promise<{ created: number; skipped: number; failed: number; failures: { crmuserId: number; name: string; error: string }[] }> {
    const tally = { created: 0, skipped: 0, failed: 0 };
    // On garde QUI a échoué (pas juste un compteur) : un run de paiement ne doit
    // pas droper des commerciaux en silence — l'admin doit pouvoir relancer le set.
    const failures: { crmuserId: number; name: string; error: string }[] = [];
    let i = 0;
    const worker = async () => {
      while (i < targets.length) {
        const t = targets[i++];
        try {
          const st = await this.generateForPerson(t.crmuserId, t.name, t.idAffiliate ?? 0);
          tally[st ? 'created' : 'skipped']++;
        } catch (err) {
          tally.failed++;
          const msg = err instanceof Error ? err.message : String(err);
          console.error(`generateBatch: échec crmuser ${t.crmuserId} (${t.name}) — ${msg}`);
          failures.push({ crmuserId: t.crmuserId, name: t.name, error: msg });
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return { ...tally, failures };
  }

  // Admin overrides a fee line amount with a justification (the route restricts
  // this to generated statements). The original engine value is preserved.
  editFeeItem(statementId: number, itemId: number, amount: number, comment: string) {
    return this.statementRepo.editFeeItem(statementId, itemId, amount, comment);
  }

  // Coche « lu/vérifié » sur une ligne (aide à la revue admin).
  setFeeItemReviewed(statementId: number, itemId: number, reviewed: boolean) {
    return this.statementRepo.setFeeItemReviewed(statementId, itemId, reviewed);
  }

  // Supprime une ligne d'un relevé → son devis redevient « en attente » (live).
  deleteFeeItem(statementId: number, itemId: number) {
    return this.statementRepo.deleteFeeItem(statementId, itemId);
  }

  // Devis (id_prestation) à flaguer « commission payée » côté CRM pour un lot de relevés.
  estimateIdsForStatements(statementIds: number[]) {
    return this.statementRepo.estimateIdsForStatements(statementIds);
  }

  // ── Commissions ledger (admin) ───────────────────────────────────────────────

  // Pending commissions for a person = live items NOT yet on any statement
  // (excludes every status, generated included). The "en attente" of the ledger.
  // Les devis « consommés » (commission ≤ 0) ne sont pas des commissions en attente.
  async pendingCommissions(crmuserId: number): Promise<FeeItemInput[]> {
    const items = await this.computeLiveItems(crmuserId, ['generated', 'validated', 'accepted', 'paid']);
    return items.filter(i => i.payable !== false);
  }

  // Persisted commission lines across statements (with their state), filterable.
  ledger(filters: { commercialId?: number; from?: string; to?: string }) {
    return this.statementRepo.ledgerItems(filters);
  }

  findAll()                                     { return this.statementRepo.findAll(); }
  findById(id: number)                          { return this.statementRepo.findById(id); }
  findByUser(userId: number)                    { return this.statementRepo.findByCommercialId(userId); }
  updateStatus(id: number, status: Parameters<StatementRepository['updateStatus']>[1]) {
    return this.statementRepo.updateStatus(id, status);
  }
  transition(id: number, from: StatementStatus, to: StatementStatus) {
    return this.statementRepo.transition(id, from, to);
  }
  markPaying(ids: number[], batchId: string, at: string) { return this.statementRepo.markPaying(ids, batchId, at); }
  revertPaying(id: number)                      { return this.statementRepo.revertPaying(id); }
  refuse(id: number, comment: string, by: 'commercial' | 'daf', from: Parameters<StatementRepository['refuse']>[3], lines?: Parameters<StatementRepository['refuse']>[4]) { return this.statementRepo.refuse(id, comment, by, from, lines); }
  approve(id: number)                           { return this.statementRepo.approve(id); }
  resetReviewed(id: number)                     { return this.statementRepo.resetReviewed(id); }
  revalidate(id: number)                        { return this.statementRepo.revalidate(id); }
  updateInvoicePath(id: number, path: string, vatEligible?: boolean) { return this.statementRepo.updateInvoicePath(id, path, vatEligible); }
  reviewInvoice(id: number)                     { return this.statementRepo.reviewInvoice(id); }
  rejectInvoice(id: number, comment: string | null) { return this.statementRepo.rejectInvoice(id, comment); }
  setPendingInvoice(id: number, path: string, ocr: unknown) { return this.statementRepo.setPendingInvoice(id, path, ocr); }
  forceValidateInvoice(id: number, vatEligible: boolean) { return this.statementRepo.forceValidateInvoice(id, vatEligible); }
  addFeeItem(id: number, input: FeeItemInput)   { return this.statementRepo.addFeeItem(id, input); }
  delete(id: number)                            { return this.statementRepo.delete(id); }
  purge(id: number)                             { return this.statementRepo.purge(id); }
}
