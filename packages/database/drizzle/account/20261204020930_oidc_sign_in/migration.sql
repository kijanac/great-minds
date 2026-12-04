CREATE TABLE `oidc_identities` (
	`id` text PRIMARY KEY,
	`issuer` text NOT NULL,
	`subject` text NOT NULL,
	`user_id` text,
	`email` text,
	`name` text,
	`access` text NOT NULL,
	`requested_at` text NOT NULL,
	`decided_at` text,
	`decided_by` text,
	`refresh_token` text,
	`checked_at` text,
	CONSTRAINT `oidc_identities_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `oidc_identities_decided_by_fkey` FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_oidc_identities_access" CHECK("access" in ('pending', 'granted', 'denied')),
	CONSTRAINT "ck_oidc_identities_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_oidc_identities_email_type" CHECK("email" IS NULL OR (length("email") <= 320))
);
--> statement-breakpoint
CREATE TABLE `server_admins` (
	`user_id` text PRIMARY KEY,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `server_admins_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_server_admins_user_id_present" CHECK("user_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_oidc_identities_issuer_subject` ON `oidc_identities` (`issuer`,`subject`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_oidc_identities_user_id` ON `oidc_identities` (`user_id`);