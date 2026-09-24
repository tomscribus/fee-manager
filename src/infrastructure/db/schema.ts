import { sqliteTable, integer, text, customType, index, uniqueIndex } from "drizzle-orm/sqlite-core";
import { toCents, fromCents } from "../../lib/money";

// Montant monétaire : STOCKÉ en centimes (entier, exactitude financière — aucune
// dérive sur somme/comparaison), EXPOSÉ en euros à l'app (Drizzle convertit
// automatiquement read/write). Convention d'arrondi unique = lib/money (½ haut).
const moneyCents = customType<{ data: number; driverData: number }>({
  dataType() { return "integer"; },
  toDriver(euros: number): number { return toCents(euros); },
  fromDriver(cents: number): number { return fromCents(cents); },
});
import { sql, relations } from "drizzle-orm";
import {
  ConditionType,
  ConclusionType,
  type ConditionParams,
  type ConclusionParams,
  type DataSourceProperty,
  type RoleFilter,
} from "../../domain/rule";
import type { StatementStatus } from "../../domain/statement-status";

export const dataSources = sqliteTable("data_sources", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  url: text("url").notNull(),
  method: text("method").$type<"GET" | "POST">().notNull().default("GET"),
  headers: text("headers", { mode: "json" })
    .$type<Record<string, string>>()
    .notNull()
    .default({}),
  properties: text("properties", { mode: "json" })
    .$type<DataSourceProperty[]>()
    .notNull()
    .default([]),
  roleFilters: text("role_filters", { mode: "json" })
    .$type<RoleFilter[]>()
    .notNull()
    .default([]),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const ruleSets = sqliteTable("rule_sets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  // 'cumulative' (défaut) = s'additionne aux autres ; 'exclusive' = court-circuite le reste
  // POUR CE DEVIS dès qu'il produit. `priority` ordonne les exclusifs (plus grand = 1er évalué).
  mode: text("mode").$type<"cumulative" | "exclusive">().notNull().default("cumulative"),
  priority: integer("priority").notNull().default(0),
  // The data source (CRM feed) this set operates on. A set only runs when the
  // current run targets its data source — that's how internal vs affiliate
  // rules are kept apart, without the engine knowing any "role".
  dataSourceId: integer("data_source_id").references(() => dataSources.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const ruleSetConditions = sqliteTable("rule_set_conditions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleSetId: integer("rule_set_id")
    .notNull()
    .references(() => ruleSets.id, { onDelete: "cascade" }),
  type: text("type").$type<ConditionType>().notNull(),
  params: text("params", { mode: "json" }).$type<ConditionParams>().notNull(),
  dataSourceId: integer("data_source_id").references(() => dataSources.id, {
    onDelete: "set null",
  }),
  sortOrder: integer("sort_order").notNull().default(0),
  logicalOperator: text("logical_operator")
    .$type<"and" | "or">()
    .notNull()
    .default("and"),
});

export const rules = sqliteTable("rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  priority: integer("priority").notNull().default(0),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  ruleSetId: integer("rule_set_id")
    .notNull()
    .references(() => ruleSets.id),
  conditionMode: text("condition_mode")
    .$type<"each_any_line" | "all_same_line">()
    .notNull()
    .default("each_any_line"),
  // archived = retirée définitivement (exclue du moteur, conservée pour l'historique,
  // jamais réutilisée). currentVersionId pointe vers la version courante (rule_versions).
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  currentVersionId: integer("current_version_id"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

// Versions IMMUABLES d'une règle : à chaque create/update on fige un snapshot
// complet (conditions + conclusion). Les relevés référencent la version appliquée
// (fee_items.rules_detail[].ruleVersionId) → on peut toujours revoir la définition
// EXACTE utilisée, même si la règle est ensuite modifiée, archivée ou supprimée.
// Pas de FK sur rule_id : table d'audit découplée qui survit à tout.
export type RuleVersionSnapshot = {
  name: string;
  priority: number;
  conditionMode: "each_any_line" | "all_same_line";
  ruleSetId: number;
  conditions: { type: string; params: unknown }[];
  conclusion: { params: unknown; aggregate?: "sum" } | null;
};

export const ruleVersions = sqliteTable("rule_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleId: integer("rule_id").notNull(),
  version: integer("version").notNull(),
  snapshot: text("snapshot", { mode: "json" }).$type<RuleVersionSnapshot>().notNull(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
});

export const ruleConditions = sqliteTable("rule_conditions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleId: integer("rule_id")
    .notNull()
    .references(() => rules.id, { onDelete: "cascade" }),
  type: text("type").$type<ConditionType>().notNull(),
  params: text("params", { mode: "json" }).$type<ConditionParams>().notNull(),
  dataSourceId: integer("data_source_id").references(() => dataSources.id, {
    onDelete: "set null",
  }),
  sortOrder: integer("sort_order").notNull().default(0),
  logicalOperator: text("logical_operator")
    .$type<"and" | "or">()
    .notNull()
    .default("and"),
});

export const ruleConclusions = sqliteTable("rule_conclusions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ruleId: integer("rule_id")
    .notNull()
    .unique()
    .references(() => rules.id, { onDelete: "cascade" }),
  type: text("type").$type<ConclusionType>().notNull(),
  params: text("params", { mode: "json" }).$type<ConclusionParams>().notNull(),
  // 'sum' = applique la conclusion à chaque ligne matchée et somme ; null = ligne primaire.
  aggregate: text("aggregate").$type<"sum">(),
});

export const commissionStatements = sqliteTable("commission_statements", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  commercialId: integer("commercial_id").notNull(),
  commercialName: text("commercial_name").notNull(),
  // Population du payé (0 = interne, >0 = affilié) : sert au périmètre des
  // managers (affilié vs interne). Posé à la génération.
  idAffiliate: integer("id_affiliate").notNull().default(0),
  // generated : généré par l'admin, en relecture, INVISIBLE du commercial
  // validated : validé par l'admin → devient visible du commercial
  // contested : refusé par le commercial (avec disputeComment) → renvoyable à validated par l'admin
  // accepted  : accepté par le commercial (accord explicite)
  // paying     : fichier SEPA généré et envoyé à la banque (en attente de confirmation) — DAF
  // paid       : virement confirmé par le DAF (exige une facture)
  status: text("status")
    .$type<StatementStatus>()
    .notNull()
    .default("generated"),
  // Motif de refus saisi en contested (par le commercial OU le DAF), effacé à la revalidation.
  disputeComment: text("dispute_comment"),
  // Origine du refus quand status='contested' : 'commercial' (revalider → validated, le
  // commercial re-accepte) ou 'daf' (2e contrôle KO → revalider → accepted DIRECT, le
  // commercial n'est pas re-sollicité). Null hors contested.
  contestedBy: text("contested_by").$type<"commercial" | "daf">(),
  invoicePath: text("invoice_path"),
  // Lot SEPA : identifiant (= MsgId du pain.001) et horodatage posés quand le DAF exporte
  // le fichier (accepted → paying). Permet de re-télécharger LE MÊME lot (même MsgId → la
  // banque dédupe) au lieu d'en générer un nouveau, et de tracer l'envoi. Effacés au revert.
  sepaBatchId: text("sepa_batch_id"),
  sepaAt: text("sepa_at"),
  // Entité payeuse utilisée pour CET export ('internal' | 'affiliate'). Figée à l'export pour que
  // le re-téléchargement du lot reproduise le MÊME fichier (même débiteur), même si la config a
  // changé depuis. Null = exports antérieurs à la gestion multi-entités.
  sepaPayer: text("sepa_payer").$type<'internal' | 'affiliate'>(),
  // Facture DÉPOSÉE mais recalée par l'OCR : garée en attente de contrôle MANUEL par le
  // DAF (bypass OCR). `pendingOcr` = le résultat OCR (pourquoi ça n'a pas matché), affiché
  // au DAF pour sa revue. Le DAF valide (pending → invoicePath) ou rejette (efface). Le
  // dépôt d'une facture conforme (invoicePath posé) efface aussi le pending (superseded).
  pendingInvoicePath: text("pending_invoice_path"),
  pendingOcr: text("pending_ocr", { mode: "json" }).$type<unknown>(),
  // Revue de la facture par le contrôle de gestion : horodatage posé quand il clique
  // « Valider la facture » (après dépôt OCR-conforme). Null = facture pas encore validée →
  // NON exportable en SEPA. Remis à null à chaque (re)dépôt de facture (re-revue obligatoire).
  invoiceReviewedAt: text("invoice_reviewed_at"),
  // Statut TVA FIGÉ au dépôt de la facture (null = pas encore figé → on lit le live
  // billing_info). Une fois la facture déposée, le paiement DOIT suivre ce snapshot
  // (la facture a été émise — et OCR-vérifiée — en TTC ou HT selon ce statut).
  vatEligible: integer("vat_eligible", { mode: "boolean" }),
  total: moneyCents("total").notNull().default(0), // stocké en centimes, exposé en euros
  // Mois de clôture (référence) 'YYYY-MM' posé à la génération = borne cumulative choisie.
  // Distinct de la période des lignes (qui peut déborder à cause du rattrapage). Null pour les
  // relevés générés sans mois (ancien comportement / génération non bornée).
  closingMonth: text("closing_month"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => ({
  commercialStatusIdx: index("idx_statements_commercial_status").on(t.commercialId, t.status),
  // Anti-double-génération : AU PLUS UN relevé « ouvert » (generated/contested) par
  // (commercial, MOIS de clôture). Clôture mensuelle : juillet et août sont indépendants
  // (août n'est pas bloqué par juillet ouvert). ifnull('') = « un seul ouvert non borné »
  // pour les relevés sans mois (legacy). Garde-fou DB contre la course check-then-create.
  oneOpenPerCommercial: uniqueIndex("idx_one_open_statement_per_commercial")
    .on(t.commercialId, sql`ifnull(${t.closingMonth}, '')`)
    .where(sql`${t.status} in ('generated','contested')`),
}));

// Infos de facturation, renseignées par le commercial/affilié LUI-MÊME dans son
// espace (self-service), keyées sur son crmuser_id (le pivot des relevés). IBAN
// stocké en clair MAIS jamais exposé dans l'audit (le champ `iban` est rédigé par
// auditMiddleware). vat_eligible : l'user facture-t-il la TVA (false = non
// assujetti / 293B → facture HT seule, impacte l'OCR et l'appel à facture).
export const billingInfo = sqliteTable("billing_info", {
  crmuserId:   integer("crmuser_id").primaryKey(),
  idAffiliate: integer("id_affiliate").notNull().default(0),
  vatEligible: integer("vat_eligible", { mode: "boolean" }).notNull().default(true),
  iban:        text("iban"),
  bic:         text("bic"),            // BIC/SWIFT de la banque du payé (virement SEPA)
  billingName: text("billing_name"),   // raison sociale émettrice de la facture (créditeur SEPA + appel à facture)
  updatedAt:   text("updated_at").notNull().default(sql`(datetime('now'))`),
  updatedBy:   text("updated_by"),
});

export type RulesDetailEntry = {
  ruleId: number;
  ruleName: string;
  commission: number;
  op?: "multiply" | "add" | "subtract";
  value?: number;
  ruleVersionId?: number | null;   // version EXACTE de la règle appliquée (audit)
  // Termes résolus de la formule (règles productrices) → calcul lisible
  // « 60 × 16 = 960 ». Générique : aucun champ métier en dur.
  terms?: {
    role: "base" | "multiplier" | "addition";
    kind: "fixed" | "field" | "range";
    field?: string;
    value: number;
  }[];
};

export const feeItems = sqliteTable("fee_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  statementId: integer("statement_id")
    .notNull()
    .references(() => commissionStatements.id, { onDelete: "cascade" }),
  type: text("type")
    .$type<"rule_commission" | "manual">()
    .notNull()
    .default("rule_commission"),
  label: text("label").notNull(),
  dealProjectId: integer("deal_project_id"),
  // id du PROJET CRM (distinct de dealProjectId qui stocke l'id du DEVIS/prestation).
  // Informatif : affiché dans le détail de la ligne (manager + commercial).
  crmProjectId: integer("crm_project_id"),
  dealName: text("deal_name"),
  // amount = montant effectif (peut être ajusté par l'admin) ; computedAmount =
  // montant d'origine calculé par le moteur ; adjustmentComment = justification
  // de l'ajustement admin (null si non ajusté). Stockés en centimes, exposés en euros.
  amount: moneyCents("amount").notNull(),
  computedAmount: moneyCents("computed_amount"),
  // Montant TTC du DEVIS (valeur de la vente), informatif — affiché dans le détail. Null
  // pour les lignes générées avant l'ajout du champ.
  totalTtc: moneyCents("total_ttc"),
  // false = ligne « consommée » : un devis traité par une règle dont la commission
  // nette est ≤ 0 (plancher 0). Stockée pour la DÉDUPLICATION (le devis ne réapparaît
  // plus aux cycles suivants) mais EXCLUE de l'affichage du relevé et du total.
  payable: integer("payable", { mode: "boolean" }).notNull().default(true),
  adjustmentComment: text("adjustment_comment"),
  rulesDetail: text("rules_detail", { mode: "json" }).$type<
    RulesDetailEntry[]
  >(),
  quoteRef: text("quote_ref"),
  quoteDate: text("quote_date"),
  // Date d'ÉLIGIBILITÉ affichée sous la ligne. Pour PV/PAC = pose du projet ; pour l'ITE =
  // accord mairie + acompte (donc PAS la pose). `installDateKind` dit laquelle : 'pose' |
  // 'mairie' | 'acompte' (null pour les lignes générées avant l'ajout du champ → « Pose »).
  installDate: text("install_date"),
  installDateKind: text("install_date_kind"),
  contactId: integer("contact_id"),
  contactName: text("contact_name"),
  categories: text("categories", { mode: "json" }).$type<string[]>(),
  // Aide à la revue admin : coche « lu/vérifié » posée pendant la validation du
  // relevé (purement indicatif, n'impacte pas le calcul).
  reviewed: integer("reviewed", { mode: "boolean" }).notNull().default(false),
  // Contestation LIGNE À LIGNE par le commercial (au refus) : montant qu'il propose +
  // motif. Null = ligne non contestée. Le manager voit la proposition et décide (édite
  // le vrai `amount` s'il l'accepte) ; effacés à la revalidation. Montant en centimes.
  disputeAmount: moneyCents("dispute_amount"),
  disputeComment: text("dispute_comment"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => ({
  statementIdx: index("idx_fee_items_statement").on(t.statementId),
  quoteDateIdx: index("idx_fee_items_quote_date").on(t.quoteDate),
}));

// Append-only audit trail of mutating admin/user actions (captured by middleware).
export const auditLog = sqliteTable("audit_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actorId: integer("actor_id").notNull(),
  actorName: text("actor_name").notNull(),
  actorRole: text("actor_role").notNull(),
  method: text("method").notNull(),
  path: text("path").notNull(),
  entityType: text("entity_type"),
  entityId: integer("entity_id"),
  status: integer("status").notNull(),
  payload: text("payload", { mode: "json" }).$type<unknown>(),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => ({
  createdIdx: index("idx_audit_created").on(t.createdAt),
}));

// Portefeuille d'AVANCES par commercial, tenu en GRAND-LIVRE (une ligne = un mouvement) :
//   amount > 0  → avance accordée au commercial (le DAF lui verse une avance)
//   amount < 0  → prélèvement sur cette avance, au paiement d'un relevé
// Le « portefeuille » n'est PAS une entité : c'est le SOLDE = SUM(amount) du commercial
// (positif = avance restant à récupérer). Le reliquat roule donc tout seul d'un paiement au
// suivant. Le RELEVÉ n'est jamais modifié : l'avance réduit le CASH viré (montant SEPA), pas
// la commission due — sinon on brouille « ce qui est gagné » et « ce qui est versé ».
export const advances = sqliteTable("advances", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  crmuserId: integer("crmuser_id").notNull(),
  // Dénormalisé (comme commission_statements) : reste lisible même si le CRM change.
  commercialName: text("commercial_name").notNull(),
  label: text("label").notNull(),
  amount: moneyCents("amount").notNull(),   // centimes SIGNÉS (cf. ci-dessus)
  // Posé UNIQUEMENT sur un prélèvement (null pour une avance accordée, qui est libre) : dit de
  // quel paiement il est né → traçabilité, et permet de RELÂCHER le prélèvement si le virement
  // est annulé (revert paying → approved), sinon l'avance serait consommée sans virement.
  statementId: integer("statement_id"),
  createdBy: integer("created_by"),
  createdAt: text("created_at")
    .notNull()
    .default(sql`(datetime('now'))`),
}, (t) => ({
  crmuserIdx:   index("idx_advances_crmuser").on(t.crmuserId),
  statementIdx: index("idx_advances_statement").on(t.statementId),
}));

// Comptes DÉBITEURS de l'entreprise (d'où partent les virements), configurables depuis l'écran
// Paiements. Il y a DEUX entités juridiques : une paie les commerciaux INTERNES, l'autre les
// AFFILIÉS. Le DAF choisit l'entité au moment de l'export (un fichier pain.001 ne porte qu'UN
// compte débiteur, donc un lot = une entité).
//
// Avant, il n'existait qu'un compte unique en secrets Cloudflare (COMPANY_NAME/IBAN/BIC) : changer
// de banque imposait une intervention en ligne de commande. Les secrets restent le REPLI quand
// l'entité choisie n'est pas renseignée — l'ajout de cette table ne casse donc rien.
//
// ⚠️ Champ SENSIBLE : modifier un de ces IBAN redirige TOUS les virements de commissions (vecteur
// classique de fraude au faux virement). D'où : permission `fees.payments` requise, IBAN jamais
// renvoyé en clair par l'API (4 derniers chiffres seulement), et trace d'audit à chaque changement
// (`iban_last4` + auteur — la clé `iban` étant rédigée par l'audit, on journalise les 4 derniers
// chiffres pour garder un trail détectable sans écrire d'IBAN complet dans audit_log).
export type CompanyAccountKey = 'internal' | 'affiliate';

export const companyAccount = sqliteTable("company_account", {
  key:       text("key").primaryKey().$type<CompanyAccountKey>(),
  name:      text("name").notNull(),            // raison sociale (débiteur + partie initiatrice du pain.001)
  iban:      text("iban").notNull(),
  bic:       text("bic").notNull(),
  updatedAt: text("updated_at").notNull().default(sql`(datetime('now'))`),
  updatedBy: text("updated_by"),
});

export const commissionStatementsRelations = relations(
  commissionStatements,
  ({ many }) => ({
    feeItems: many(feeItems),
  }),
);

export const feeItemsRelations = relations(feeItems, ({ one }) => ({
  statement: one(commissionStatements, {
    fields: [feeItems.statementId],
    references: [commissionStatements.id],
  }),
}));

export const ruleSetsRelations = relations(ruleSets, ({ many }) => ({
  conditions: many(ruleSetConditions),
  rules: many(rules),
}));

export const ruleSetConditionsRelations = relations(
  ruleSetConditions,
  ({ one }) => ({
    ruleSet: one(ruleSets, {
      fields: [ruleSetConditions.ruleSetId],
      references: [ruleSets.id],
    }),
  }),
);

export const rulesRelations = relations(rules, ({ many, one }) => ({
  conditions: many(ruleConditions),
  conclusion: one(ruleConclusions, {
    fields: [rules.id],
    references: [ruleConclusions.ruleId],
  }),
  ruleSet: one(ruleSets, {
    fields: [rules.ruleSetId],
    references: [ruleSets.id],
  }),
}));

export const ruleConditionsRelations = relations(ruleConditions, ({ one }) => ({
  rule: one(rules, { fields: [ruleConditions.ruleId], references: [rules.id] }),
}));

export const ruleConclusionsRelations = relations(
  ruleConclusions,
  ({ one }) => ({
    rule: one(rules, {
      fields: [ruleConclusions.ruleId],
      references: [rules.id],
    }),
  }),
);
