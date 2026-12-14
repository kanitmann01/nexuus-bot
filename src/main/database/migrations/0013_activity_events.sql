CREATE TABLE `activity_events` (
	`id` text PRIMARY KEY NOT NULL,
	`ts` integer NOT NULL,
	`kind` text NOT NULL,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`status` text NOT NULL,
	`detail_code` text,
	`routine` integer DEFAULT false NOT NULL,
	`model_call_id` text
);
--> statement-breakpoint
CREATE INDEX `activity_events_ts_idx` ON `activity_events` (`ts`);--> statement-breakpoint
CREATE INDEX `activity_events_kind_ts_idx` ON `activity_events` (`kind`,`ts`);
