CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor_id` integer NOT NULL,
	`actor_name` text NOT NULL,
	`actor_role` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`entity_type` text,
	`entity_id` integer,
	`status` integer NOT NULL,
	`payload` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_audit_created` ON `audit_log` (`created_at`);--> statement-breakpoint
CREATE TABLE `billing_info` (
	`crmuser_id` integer PRIMARY KEY NOT NULL,
	`id_affiliate` integer DEFAULT 0 NOT NULL,
	`vat_eligible` integer DEFAULT true NOT NULL,
	`iban` text,
	`bic` text,
	`billing_name` text,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE TABLE `commission_statements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`commercial_id` integer NOT NULL,
	`commercial_name` text NOT NULL,
	`id_affiliate` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'generated' NOT NULL,
	`dispute_comment` text,
	`invoice_path` text,
	`vat_eligible` integer,
	`total` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_statements_commercial_status` ON `commission_statements` (`commercial_id`,`status`);--> statement-breakpoint
CREATE TABLE `data_sources` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`method` text DEFAULT 'GET' NOT NULL,
	`headers` text DEFAULT '{}' NOT NULL,
	`properties` text DEFAULT '[]' NOT NULL,
	`role_filters` text DEFAULT '[]' NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fee_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`statement_id` integer NOT NULL,
	`type` text DEFAULT 'rule_commission' NOT NULL,
	`label` text NOT NULL,
	`deal_project_id` integer,
	`deal_name` text,
	`amount` integer NOT NULL,
	`computed_amount` integer,
	`adjustment_comment` text,
	`rules_detail` text,
	`quote_ref` text,
	`quote_date` text,
	`install_date` text,
	`contact_id` integer,
	`contact_name` text,
	`categories` text,
	`reviewed` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`statement_id`) REFERENCES `commission_statements`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_fee_items_statement` ON `fee_items` (`statement_id`);--> statement-breakpoint
CREATE INDEX `idx_fee_items_quote_date` ON `fee_items` (`quote_date`);--> statement-breakpoint
CREATE TABLE `rule_conclusions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`type` text NOT NULL,
	`params` text NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rule_conclusions_rule_id_unique` ON `rule_conclusions` (`rule_id`);--> statement-breakpoint
CREATE TABLE `rule_conditions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`type` text NOT NULL,
	`params` text NOT NULL,
	`data_source_id` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`logical_operator` text DEFAULT 'and' NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `rules`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`data_source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `rule_set_conditions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_set_id` integer NOT NULL,
	`type` text NOT NULL,
	`params` text NOT NULL,
	`data_source_id` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`logical_operator` text DEFAULT 'and' NOT NULL,
	FOREIGN KEY (`rule_set_id`) REFERENCES `rule_sets`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`data_source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `rule_sets` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`data_source_id` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`data_source_id`) REFERENCES `data_sources`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `rule_versions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` integer NOT NULL,
	`version` integer NOT NULL,
	`snapshot` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`priority` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`rule_set_id` integer NOT NULL,
	`condition_mode` text DEFAULT 'each_any_line' NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`current_version_id` integer,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`rule_set_id`) REFERENCES `rule_sets`(`id`) ON UPDATE no action ON DELETE no action
);
