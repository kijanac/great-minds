CREATE TABLE `__new_users` (
	`id` text PRIMARY KEY,
	`email` text,
	`sponsored` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	CONSTRAINT "ck_users_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_users_email_type" CHECK("email" IS NULL OR (length("email") <= 320)),
	CONSTRAINT "ck_users_sponsored_type" CHECK("sponsored" IN (0, 1))
);--> statement-breakpoint
INSERT INTO `__new_users`(`id`, `email`, `sponsored`, `created_at`, `deleted_at`) SELECT `id`, `email`, `sponsored`, `created_at`, `deleted_at` FROM `users`;--> statement-breakpoint
DROP TABLE `users`;--> statement-breakpoint
ALTER TABLE `__new_users` RENAME TO `users`;--> statement-breakpoint
CREATE UNIQUE INDEX `ix_users_email` ON `users` (`email`);--> statement-breakpoint
CREATE INDEX `ix_users_deleted_at` ON `users` (`deleted_at`) WHERE "users"."deleted_at" IS NOT NULL;
