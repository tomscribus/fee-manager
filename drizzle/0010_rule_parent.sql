ALTER TABLE `rules` ADD `parent_rule_id` integer REFERENCES `rules`(`id`);
