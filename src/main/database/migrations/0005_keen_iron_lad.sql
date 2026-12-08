CREATE TABLE `model_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`endpoint` text NOT NULL,
	`started_at` integer NOT NULL,
	`purpose` text NOT NULL,
	`duration_ms` integer,
	`outcome` text NOT NULL,
	`request_bytes` integer,
	`response_bytes` integer
);
