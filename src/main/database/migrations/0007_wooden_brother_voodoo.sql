CREATE TABLE `action_receipts` (
	`proposal_id` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`executed_at` integer NOT NULL
);
