CREATE TABLE `calendar_item_checks` (
	`scope_key` text NOT NULL,
	`item_key` text NOT NULL,
	`checked` integer NOT NULL,
	PRIMARY KEY(`scope_key`, `item_key`)
);
