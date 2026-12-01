CREATE TABLE `sign_in_links` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `sign_in_links_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_sign_in_links_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_sign_in_links_code_hash_type" CHECK(length("code_hash") <= 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_sign_in_links_code_hash` ON `sign_in_links` (`code_hash`);