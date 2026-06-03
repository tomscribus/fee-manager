import { sqliteTable, integer, text, real } from 'drizzle-orm/sqlite-core';
import { sql, relations } from 'drizzle-orm';
import { ConditionType, ConclusionType, type ConditionParams, type ConclusionParams, type DataSourceProperty } from '../../domain/rule';

export const dataSources = sqliteTable('data_sources', {
  id:         integer('id').primaryKey({ autoIncrement: true }),
  name:       text('name').notNull(),
  url:        text('url').notNull(),
  method:     text('method').$type<'GET' | 'POST'>().notNull().default('GET'),
  headers:    text('headers', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),
  properties: text('properties', { mode: 'json' }).$type<DataSourceProperty[]>().notNull().default([]),
  isRoot:     integer('is_root', { mode: 'boolean' }).notNull().default(false),
  isGlobal:   integer('is_global', { mode: 'boolean' }).notNull().default(false),
  parentDsId: integer('parent_ds_id'),
  createdAt:  text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt:  text('updated_at').notNull().default(sql`(datetime('now'))`),
});

export const rules = sqliteTable('rules', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  priority: integer('priority').notNull().default(0),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  parentRuleId:   integer('parent_rule_id'),
  conclusionMode: text('conclusion_mode').$type<'replace' | 'add' | 'multiply' | 'divide'>().notNull().default('replace'),
  createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
});

export const ruleConditions = sqliteTable('rule_conditions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ruleId: integer('rule_id')
    .notNull()
    .references(() => rules.id, { onDelete: 'cascade' }),
  type: text('type').$type<ConditionType>().notNull(),
  params: text('params', { mode: 'json' }).$type<ConditionParams>().notNull(),
  dataSourceId: integer('data_source_id').references(() => dataSources.id, { onDelete: 'set null' }),
  sortOrder: integer('sort_order').notNull().default(0),
  logicalOperator: text('logical_operator').$type<'and' | 'or'>().notNull().default('and'),
});

export const ruleConclusions = sqliteTable('rule_conclusions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ruleId: integer('rule_id')
    .notNull()
    .unique()
    .references(() => rules.id, { onDelete: 'cascade' }),
  type: text('type').$type<ConclusionType>().notNull(),
  params: text('params', { mode: 'json' }).$type<ConclusionParams>().notNull(),
});


export const commissionStatements = sqliteTable('commission_statements', {
  id:             integer('id').primaryKey({ autoIncrement: true }),
  commercialId:   integer('commercial_id').notNull(),
  commercialName: text('commercial_name').notNull(),
  status:         text('status').$type<'draft' | 'submitted' | 'validated' | 'paid'>().notNull().default('draft'),
  invoicePath:    text('invoice_path'),
  total:          real('total').notNull().default(0),
  createdAt:      text('created_at').notNull().default(sql`(datetime('now'))`),
});

export const feeItems = sqliteTable('fee_items', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  statementId:   integer('statement_id').notNull().references(() => commissionStatements.id, { onDelete: 'cascade' }),
  type:          text('type').$type<'rule_commission' | 'manual'>().notNull().default('rule_commission'),
  label:         text('label').notNull(),
  dealProjectId: integer('deal_project_id'),
  dealName:      text('deal_name'),
  amount:        real('amount').notNull(),
  createdAt:     text('created_at').notNull().default(sql`(datetime('now'))`),
});

export const commissionStatementsRelations = relations(commissionStatements, ({ many }) => ({
  feeItems: many(feeItems),
}));

export const feeItemsRelations = relations(feeItems, ({ one }) => ({
  statement: one(commissionStatements, { fields: [feeItems.statementId], references: [commissionStatements.id] }),
}));

export const rulesRelations = relations(rules, ({ many, one }) => ({
  conditions: many(ruleConditions),
  conclusion: one(ruleConclusions, {
    fields: [rules.id],
    references: [ruleConclusions.ruleId],
  }),
  parent: one(rules, {
    fields: [rules.parentRuleId],
    references: [rules.id],
    relationName: 'rule_children',
  }),
  children: many(rules, { relationName: 'rule_children' }),
}));

export const ruleConditionsRelations = relations(ruleConditions, ({ one }) => ({
  rule: one(rules, { fields: [ruleConditions.ruleId], references: [rules.id] }),
}));

export const ruleConclusionsRelations = relations(ruleConclusions, ({ one }) => ({
  rule: one(rules, { fields: [ruleConclusions.ruleId], references: [rules.id] }),
}));
