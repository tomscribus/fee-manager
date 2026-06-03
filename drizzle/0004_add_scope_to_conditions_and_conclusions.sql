ALTER TABLE `rule_conditions` ADD `scope` text NOT NULL DEFAULT 'deal';
--> statement-breakpoint
ALTER TABLE `rule_conclusions` ADD `scope` text NOT NULL DEFAULT 'deal';
