CREATE TABLE `rule_conclusions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`type` text NOT NULL,
	`params` text NOT NULL, `scope` text NOT NULL DEFAULT 'deal',
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE TABLE `rule_conditions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`type` text NOT NULL,
	`params` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`logical_operator` text DEFAULT 'and' NOT NULL, `scope` text NOT NULL DEFAULT 'deal', `data_source_id` integer REFERENCES `data_sources`(`id`) ON DELETE SET NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE TABLE `rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
, `rule_set_id` INTEGER NOT NULL DEFAULT 1 REFERENCES `rule_sets`(`id`), condition_mode text NOT NULL DEFAULT 'each_any_line', archived integer NOT NULL DEFAULT 0, current_version_id integer);--> statement-breakpoint
CREATE TABLE `data_sources` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `url` text NOT NULL,
  `method` text NOT NULL DEFAULT 'GET',
  `headers` text NOT NULL DEFAULT '{}',
  `properties` text NOT NULL DEFAULT '[]',
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
, `is_root` integer NOT NULL DEFAULT 0, `parent_ds_id` integer REFERENCES data_sources(id), `is_global` integer NOT NULL DEFAULT 0, `role_filters` text NOT NULL DEFAULT '[]');--> statement-breakpoint
CREATE TABLE `rule_sets` (
  `id`         INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name`       TEXT NOT NULL,
  `enabled`    INTEGER NOT NULL DEFAULT 1,
  `created_at` TEXT NOT NULL DEFAULT (datetime('now')),
  `updated_at` TEXT NOT NULL DEFAULT (datetime('now'))
, data_source_id integer REFERENCES data_sources(id));--> statement-breakpoint
CREATE TABLE `rule_set_conditions` (
  `id`               INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  `rule_set_id`      INTEGER NOT NULL REFERENCES `rule_sets`(`id`) ON DELETE CASCADE,
  `type`             TEXT NOT NULL,
  `params`           TEXT NOT NULL,
  `data_source_id`   INTEGER REFERENCES `data_sources`(`id`) ON DELETE SET NULL,
  `sort_order`       INTEGER NOT NULL DEFAULT 0,
  `logical_operator` TEXT NOT NULL DEFAULT 'and'
);--> statement-breakpoint
CREATE TABLE `audit_log` (`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL, `actor_id` integer NOT NULL, `actor_name` text NOT NULL, `actor_role` text NOT NULL, `method` text NOT NULL, `path` text NOT NULL, `entity_type` text, `entity_id` integer, `status` integer NOT NULL, `payload` text, `created_at` text DEFAULT (datetime('now')) NOT NULL);--> statement-breakpoint
CREATE TABLE rule_versions (
  id integer PRIMARY KEY AUTOINCREMENT,
  rule_id integer NOT NULL,
  version integer NOT NULL,
  snapshot text NOT NULL,
  created_at text NOT NULL DEFAULT (datetime('now'))
);--> statement-breakpoint
CREATE TABLE `billing_info` (
	`crmuser_id` integer PRIMARY KEY NOT NULL,
	`id_affiliate` integer DEFAULT 0 NOT NULL,
	`vat_eligible` integer DEFAULT true NOT NULL,
	`iban` text,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_by` text
, `bic` text, `billing_name` text);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "commission_statements" (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`commercial_id` integer NOT NULL,
	`commercial_name` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`invoice_path` text,
	`total` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`dispute_comment` text,
	`id_affiliate` integer DEFAULT 0 NOT NULL,
	`vat_eligible` integer
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fee_items" (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`statement_id` integer NOT NULL,
	`type` text DEFAULT 'rule_commission' NOT NULL,
	`label` text NOT NULL,
	`deal_project_id` integer,
	`deal_name` text,
	`amount` integer NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`rules_detail` text,
	`quote_ref` text,
	`contact_id` integer,
	`contact_name` text,
	`categories` text,
	`quote_date` text,
	`computed_amount` integer,
	`adjustment_comment` text,
	`install_date` text,
	`reviewed` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`statement_id`) REFERENCES `commission_statements`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `rule_conclusions_rule_id_unique` ON `rule_conclusions` (`rule_id`);--> statement-breakpoint
CREATE INDEX idx_audit_created ON audit_log (created_at);--> statement-breakpoint
CREATE INDEX `idx_statements_commercial_status` ON `commission_statements` (`commercial_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_fee_items_statement` ON `fee_items` (`statement_id`);--> statement-breakpoint
CREATE INDEX `idx_fee_items_quote_date` ON `fee_items` (`quote_date`);--> statement-breakpoint
