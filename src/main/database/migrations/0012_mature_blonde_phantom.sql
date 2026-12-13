ALTER TABLE `model_calls` ADD `request_text` text;--> statement-breakpoint
ALTER TABLE `model_calls` ADD `response_text` text;--> statement-breakpoint
ALTER TABLE `model_calls` ADD `request_truncated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `model_calls` ADD `response_truncated` integer DEFAULT false NOT NULL;