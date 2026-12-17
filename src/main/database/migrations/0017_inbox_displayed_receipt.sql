ALTER TABLE `inbox_cards` ADD `seen_in_count` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `inbox_cards`
SET `seen_in_count` = 1
WHERE `created_at` <= COALESCE(
  (SELECT max(CAST(`value` AS INTEGER), 0) FROM `meta` WHERE `key` = 'inbox_cards_last_seen_at'),
  0
);
