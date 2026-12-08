-- Discard legacy snapshots: their source is unknown, so assigning them to a folder
-- would fabricate a baseline. The next read uses the designed no-baseline state.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_workbook_snapshots` (
	`source_path` text NOT NULL,
	`captured_at` integer NOT NULL,
	`rows` text NOT NULL,
	PRIMARY KEY(`source_path`, `captured_at`)
);
--> statement-breakpoint
DROP TABLE `workbook_snapshots`;--> statement-breakpoint
ALTER TABLE `__new_workbook_snapshots` RENAME TO `workbook_snapshots`;--> statement-breakpoint
PRAGMA foreign_keys=ON;