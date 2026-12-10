CREATE TABLE `onboarding_events` (
	`id` text PRIMARY KEY NOT NULL,
	`schema_version` integer NOT NULL,
	`ts` integer NOT NULL,
	`session_id` text NOT NULL,
	`event_name` text NOT NULL,
	`step_id` text NOT NULL,
	`properties` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `onboarding_events_event_name_idx` ON `onboarding_events` (`event_name`);
