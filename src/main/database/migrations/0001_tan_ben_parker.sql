CREATE TABLE `inbox_items` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`source` text NOT NULL,
	`received_at` integer NOT NULL,
	`read` integer DEFAULT false NOT NULL
);
