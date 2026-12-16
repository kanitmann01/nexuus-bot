CREATE TABLE `local_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`salt` text NOT NULL,
	`verifier` text NOT NULL,
	`cost` integer NOT NULL,
	`block_size` integer NOT NULL,
	`parallelization` integer NOT NULL,
	`key_length` integer NOT NULL,
	`created_at` integer NOT NULL
);
