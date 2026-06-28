-- Montants en CENTIMES (entier) — exactitude financière. Rebuild des 2 tables
-- pour passer total/amount/computed_amount de `real` à `integer`, en convertissant
-- les valeurs existantes (round × 100). Données pas réelles → conversion sûre.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_commission_statements` (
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
INSERT INTO `__new_commission_statements`("id", "commercial_id", "commercial_name", "status", "invoice_path", "total", "created_at", "dispute_comment", "id_affiliate", "vat_eligible") SELECT "id", "commercial_id", "commercial_name", "status", "invoice_path", CAST(round("total"*100) AS INTEGER), "created_at", "dispute_comment", "id_affiliate", "vat_eligible" FROM `commission_statements`;--> statement-breakpoint
DROP TABLE `commission_statements`;--> statement-breakpoint
ALTER TABLE `__new_commission_statements` RENAME TO `commission_statements`;--> statement-breakpoint
CREATE TABLE `__new_fee_items` (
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
INSERT INTO `__new_fee_items`("id", "statement_id", "type", "label", "deal_project_id", "deal_name", "amount", "created_at", "rules_detail", "quote_ref", "contact_id", "contact_name", "categories", "quote_date", "computed_amount", "adjustment_comment", "install_date", "reviewed") SELECT "id", "statement_id", "type", "label", "deal_project_id", "deal_name", CAST(round("amount"*100) AS INTEGER), "created_at", "rules_detail", "quote_ref", "contact_id", "contact_name", "categories", "quote_date", CASE WHEN "computed_amount" IS NULL THEN NULL ELSE CAST(round("computed_amount"*100) AS INTEGER) END, "adjustment_comment", "install_date", "reviewed" FROM `fee_items`;--> statement-breakpoint
DROP TABLE `fee_items`;--> statement-breakpoint
ALTER TABLE `__new_fee_items` RENAME TO `fee_items`;--> statement-breakpoint
CREATE INDEX `idx_statements_commercial_status` ON `commission_statements` (`commercial_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_fee_items_statement` ON `fee_items` (`statement_id`);--> statement-breakpoint
CREATE INDEX `idx_fee_items_quote_date` ON `fee_items` (`quote_date`);--> statement-breakpoint
PRAGMA foreign_keys=ON;
