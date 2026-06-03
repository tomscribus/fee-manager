CREATE TABLE `sales` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`number` text NOT NULL,
	`date` text NOT NULL,
	`due_date` text NOT NULL,
	`status` text NOT NULL,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`subtotal` real NOT NULL,
	`tax_amount` real NOT NULL,
	`total` real NOT NULL,
	`items` text NOT NULL,
	`sales_id` integer NOT NULL,
	`sales_name` text NOT NULL,
	`sales_region` text NOT NULL
);

INSERT INTO `sales` SELECT * FROM `invoices`;

DROP TABLE `invoices`;
