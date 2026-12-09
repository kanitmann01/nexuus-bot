CREATE TABLE `calendar_breakdowns` (
	`cache_key` text PRIMARY KEY NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `calendar_checks` (
	`event_id` text NOT NULL,
	`idx` integer NOT NULL,
	`checked` integer NOT NULL,
	PRIMARY KEY(`event_id`, `idx`)
);
--> statement-breakpoint
CREATE TABLE `calendar_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
