CREATE TABLE `web_sessions` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`browser` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text NOT NULL,
	`confirmed_at` text NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `web_sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_web_sessions_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_web_sessions_token_hash_type" CHECK(length("token_hash") <= 64)
);
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_refresh_tokens_token_hash`;--> statement-breakpoint
CREATE UNIQUE INDEX `ix_web_sessions_token_hash` ON `web_sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `ix_web_sessions_user_id` ON `web_sessions` (`user_id`);--> statement-breakpoint
DROP TABLE `refresh_tokens`;