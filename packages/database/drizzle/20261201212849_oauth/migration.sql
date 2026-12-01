CREATE TABLE `oauth_records` (
	`model` text NOT NULL,
	`id` text NOT NULL,
	`payload` text NOT NULL,
	`grant_id` text,
	`user_code` text,
	`uid` text,
	`expires_at` text,
	CONSTRAINT `oauth_records_pk` PRIMARY KEY(`model`, `id`)
);
--> statement-breakpoint
CREATE TABLE `oauth_signing_keys` (
	`kid` text PRIMARY KEY,
	`sealed_key` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "ck_oauth_signing_keys_kid_present" CHECK("kid" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `ix_oauth_records_grant_id` ON `oauth_records` (`grant_id`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_user_code` ON `oauth_records` (`model`,`user_code`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_uid` ON `oauth_records` (`model`,`uid`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_expires_at` ON `oauth_records` (`expires_at`);