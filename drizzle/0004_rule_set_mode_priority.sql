ALTER TABLE `rule_sets` ADD `mode` text DEFAULT 'cumulative' NOT NULL;
ALTER TABLE `rule_sets` ADD `priority` integer DEFAULT 0 NOT NULL;
