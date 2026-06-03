CREATE TABLE `data_sources` (
  `id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
  `name` text NOT NULL,
  `url` text NOT NULL,
  `method` text NOT NULL DEFAULT 'GET',
  `headers` text NOT NULL DEFAULT '{}',
  `properties` text NOT NULL DEFAULT '[]',
  `created_at` text NOT NULL DEFAULT (datetime('now')),
  `updated_at` text NOT NULL DEFAULT (datetime('now'))
);
--> statement-breakpoint
ALTER TABLE `rule_conditions` ADD COLUMN `data_source_id` integer REFERENCES `data_sources`(`id`) ON DELETE SET NULL;
