CREATE TABLE `feedback_events` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`action` text NOT NULL,
	`item_id` text NOT NULL,
	`proposal_id` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `memories` ADD `evidence` text;