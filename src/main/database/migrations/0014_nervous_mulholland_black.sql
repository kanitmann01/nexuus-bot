CREATE TABLE `inbox_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`origin` text NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`action_label` text NOT NULL,
	`status` text DEFAULT 'waiting' NOT NULL,
	`created_at` integer NOT NULL,
	`window_hours` integer DEFAULT 24 NOT NULL,
	`notified_at` integer,
	`dismissed_at` integer,
	`accepted_at` integer,
	`draft` text,
	`snoozed_until` integer,
	`dedupe_key` text,
	`meta` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `inbox_cards_status_created_idx` ON `inbox_cards` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `inbox_cards_dedupe_idx` ON `inbox_cards` (`dedupe_key`);--> statement-breakpoint
CREATE TABLE `inbox_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`notified_at` integer NOT NULL,
	`card_count` integer NOT NULL,
	`digest` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `inbox_notifications_day_idx` ON `inbox_notifications` (`day`);