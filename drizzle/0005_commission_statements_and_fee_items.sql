CREATE TABLE `commission_statements` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `commercial_id` integer NOT NULL,
  `commercial_name` text NOT NULL,
  `status` text NOT NULL DEFAULT 'draft',
  `invoice_path` text,
  `total` real NOT NULL DEFAULT 0,
  `created_at` text NOT NULL DEFAULT (datetime('now'))
);
--> statement-breakpoint
CREATE TABLE `fee_items` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `statement_id` integer NOT NULL REFERENCES `commission_statements`(`id`) ON DELETE CASCADE,
  `type` text NOT NULL DEFAULT 'rule_commission',
  `label` text NOT NULL,
  `deal_project_id` integer,
  `deal_name` text,
  `amount` real NOT NULL,
  `created_at` text NOT NULL DEFAULT (datetime('now'))
);
