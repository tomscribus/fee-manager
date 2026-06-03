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
