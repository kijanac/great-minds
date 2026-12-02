CREATE TABLE `local_owner` (
	`id` integer PRIMARY KEY,
	`user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `local_owner_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_local_owner_single_row" CHECK("id" = 1)
);
