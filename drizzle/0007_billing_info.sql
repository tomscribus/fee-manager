CREATE TABLE IF NOT EXISTS `billing_info` (
	`crmuser_id` integer PRIMARY KEY NOT NULL,
	`id_affiliate` integer DEFAULT 0 NOT NULL,
	`vat_eligible` integer DEFAULT true NOT NULL,
	`iban` text,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_by` text
);
