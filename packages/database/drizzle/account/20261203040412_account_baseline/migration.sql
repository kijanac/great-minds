CREATE TABLE `api_keys` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`label` text NOT NULL,
	`revoked` integer NOT NULL,
	`vault_ids` text,
	`can_ask` integer DEFAULT true NOT NULL,
	`can_change` integer DEFAULT true NOT NULL,
	`expires_at` text,
	`last_used_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `api_keys_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_api_keys_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_api_keys_key_hash_type" CHECK(length("key_hash") <= 64),
	CONSTRAINT "ck_api_keys_revoked_type" CHECK("revoked" IN (0, 1)),
	CONSTRAINT "ck_api_keys_vault_ids_type" CHECK("vault_ids" IS NULL OR (json_valid("vault_ids") AND json_type("vault_ids") = 'array')),
	CONSTRAINT "ck_api_keys_can_ask_type" CHECK("can_ask" IN (0, 1)),
	CONSTRAINT "ck_api_keys_can_change_type" CHECK("can_change" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `auth_codes` (
	`id` text PRIMARY KEY,
	`email` text NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`used` integer NOT NULL,
	`failed_attempts` integer DEFAULT 0 NOT NULL,
	`client_address` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "ck_auth_codes_failed_attempts" CHECK("failed_attempts" >= 0),
	CONSTRAINT "ck_auth_codes_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_auth_codes_email_type" CHECK(length("email") <= 320),
	CONSTRAINT "ck_auth_codes_code_hash_type" CHECK(length("code_hash") <= 64),
	CONSTRAINT "ck_auth_codes_used_type" CHECK("used" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `llm_cost_events` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`user_id` text,
	`vault_id` text,
	`event_type` text NOT NULL,
	`cost_usd` text NOT NULL,
	`correlation_id` text,
	`phase` text,
	`model` text,
	`prompt_hash` text,
	`run_id` text,
	`prompt_tokens` integer,
	`completion_tokens` integer,
	`generation_id` text,
	CONSTRAINT `llm_cost_events_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_llm_cost_events_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_llm_cost_events_cost_usd_type" CHECK(ltrim("cost_usd", '-') GLOB '[0-9]*.[0-9][0-9][0-9][0-9][0-9][0-9]' AND ltrim("cost_usd", '-') NOT GLOB '*[^0-9.]*' AND length(ltrim("cost_usd", '-')) <= 13 AND length("cost_usd") - length(ltrim("cost_usd", '-')) <= 1)
);
--> statement-breakpoint
CREATE TABLE `local_owner` (
	`id` integer PRIMARY KEY,
	`user_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `local_owner_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_local_owner_single_row" CHECK("id" = 1)
);
--> statement-breakpoint
CREATE TABLE `oauth_connections` (
	`grant_id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text,
	`computer` text,
	`can_ask` integer NOT NULL,
	`can_change` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text,
	CONSTRAINT `oauth_connections_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_oauth_connections_grant_id_present" CHECK("grant_id" IS NOT NULL),
	CONSTRAINT "ck_oauth_connections_can_ask_type" CHECK("can_ask" IN (0, 1)),
	CONSTRAINT "ck_oauth_connections_can_change_type" CHECK("can_change" IN (0, 1))
);
--> statement-breakpoint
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
CREATE TABLE `replies` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`session_id` text NOT NULL,
	`status` text NOT NULL,
	`stop_requested` integer DEFAULT false NOT NULL,
	`answer` text DEFAULT '' NOT NULL,
	`sources` text DEFAULT '[]' NOT NULL,
	`error` text,
	`version` integer DEFAULT 0 NOT NULL,
	`request` text NOT NULL,
	`settlement` text,
	`dispatched_at` text,
	`generation_cursor` integer DEFAULT 0 NOT NULL,
	`active_generation_step` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `replies_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `replies_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON DELETE CASCADE,
	CONSTRAINT "replies_status_check" CHECK("status" IN ('admitting', 'running', 'settling', 'completed', 'failed', 'stopped')),
	CONSTRAINT "replies_settlement_check" CHECK(("status" = 'settling') = ("settlement" IS NOT NULL)),
	CONSTRAINT "ck_replies_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_replies_stop_requested_type" CHECK("stop_requested" IN (0, 1)),
	CONSTRAINT "ck_replies_sources_type" CHECK(json_valid("sources")),
	CONSTRAINT "ck_replies_request_type" CHECK(json_valid("request")),
	CONSTRAINT "ck_replies_settlement_type" CHECK("settlement" IS NULL OR (json_valid("settlement")))
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`query` text NOT NULL,
	`origin` text,
	`history_seq` integer,
	`history_sha256` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`idempotency_key` text,
	CONSTRAINT `sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `uq_sessions_user_idempotency` UNIQUE(`user_id`,`idempotency_key`),
	CONSTRAINT "sessions_history_receipt_check" CHECK(("history_seq" IS NULL AND "history_sha256" IS NULL) OR ("history_seq" IS NOT NULL AND "history_sha256" IS NOT NULL AND "history_seq" BETWEEN 1 AND 9007199254740991 AND (length("history_sha256") = 64 AND "history_sha256" NOT GLOB '*[^0-9a-f]*'))),
	CONSTRAINT "ck_sessions_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_sessions_origin_type" CHECK("origin" IS NULL OR (json_valid("origin"))),
	CONSTRAINT "ck_sessions_history_sha256_type" CHECK("history_sha256" IS NULL OR (length("history_sha256") <= 64))
);
--> statement-breakpoint
CREATE TABLE `shares` (
	`id` text PRIMARY KEY,
	`token` text NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` text NOT NULL,
	`created_by` text NOT NULL,
	`include_annotations` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`revoked_at` text,
	CONSTRAINT `shares_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_shares_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_shares_include_annotations_type" CHECK("include_annotations" IN (0, 1))
);
--> statement-breakpoint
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
CREATE TABLE `user_documents` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`file_path` text NOT NULL,
	`file_hash` text NOT NULL,
	`body_hash` text NOT NULL,
	`title` text,
	`url` text,
	`origin` text,
	`author` text,
	`published` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `user_documents_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `user_documents_user_id_file_path_key` UNIQUE(`user_id`,`file_path`),
	CONSTRAINT "ck_user_documents_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY,
	`email` text,
	`sponsored` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	CONSTRAINT "ck_users_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_users_email_type" CHECK("email" IS NULL OR (length("email") <= 320)),
	CONSTRAINT "ck_users_sponsored_type" CHECK("sponsored" IN (0, 1))
);
--> statement-breakpoint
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
CREATE TABLE `webauthn_challenges` (
	`challenge` text PRIMARY KEY,
	`kind` text NOT NULL,
	`user_id` text,
	`expires_at` text NOT NULL,
	CONSTRAINT `webauthn_challenges_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_webauthn_challenges_kind" CHECK("kind" in ('registration', 'authentication')),
	CONSTRAINT "ck_webauthn_challenges_challenge_present" CHECK("challenge" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `webauthn_credentials` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`credential_id` text NOT NULL CONSTRAINT `uq_webauthn_credentials_credential_id` UNIQUE,
	`public_key` text NOT NULL,
	`sign_count` integer DEFAULT 0 NOT NULL,
	`transports` text DEFAULT '[]' NOT NULL,
	`name` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text,
	CONSTRAINT `webauthn_credentials_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_webauthn_credentials_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_webauthn_credentials_transports_type" CHECK(json_valid("transports") AND json_type("transports") = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_api_keys_key_hash` ON `api_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `ix_auth_codes_email_created_at` ON `auth_codes` (`email`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_auth_codes_client_address_created_at` ON `auth_codes` (`client_address`,`created_at`) WHERE "auth_codes"."client_address" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_llm_cost_events_query_correlation` ON `llm_cost_events` (`event_type`,`correlation_id`) WHERE "llm_cost_events"."event_type" = 'query.stream' AND "llm_cost_events"."correlation_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_oauth_connections_user_id` ON `oauth_connections` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_grant_id` ON `oauth_records` (`grant_id`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_user_code` ON `oauth_records` (`model`,`user_code`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_uid` ON `oauth_records` (`model`,`uid`);--> statement-breakpoint
CREATE INDEX `ix_oauth_records_expires_at` ON `oauth_records` (`expires_at`);--> statement-breakpoint
CREATE INDEX `ix_replies_vault_id` ON `replies` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_user_id` ON `replies` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_session_id` ON `replies` (`session_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_pending_dispatch` ON `replies` (`created_at`) WHERE "replies"."status" = 'running' AND "replies"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_replies_pending_settlement` ON `replies` (`created_at`) WHERE "replies"."status" = 'settling';--> statement-breakpoint
CREATE INDEX `ix_replies_pending_admission` ON `replies` (`created_at`) WHERE "replies"."status" = 'admitting';--> statement-breakpoint
CREATE UNIQUE INDEX `uq_replies_live_session` ON `replies` (`session_id`) WHERE "replies"."status" IN ('admitting', 'running', 'settling');--> statement-breakpoint
CREATE INDEX `ix_sessions_updated_at` ON `sessions` (`updated_at`);--> statement-breakpoint
CREATE INDEX `ix_sessions_user_id` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_vault_id` ON `sessions` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_doc_path` ON `sessions` (("origin"->>'doc_path')) WHERE "sessions"."origin" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_session_id` ON `sessions` (("origin"->>'session_id')) WHERE "sessions"."origin"->>'kind' = 'answer';--> statement-breakpoint
CREATE UNIQUE INDEX `ix_shares_token` ON `shares` (`token`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shares_active_subject` ON `shares` (`created_by`,`subject_kind`,`subject_id`) WHERE "shares"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ix_sign_in_links_code_hash` ON `sign_in_links` (`code_hash`);--> statement-breakpoint
CREATE INDEX `ix_user_documents_user_id` ON `user_documents` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_users_email` ON `users` (`email`);--> statement-breakpoint
CREATE INDEX `ix_users_deleted_at` ON `users` (`deleted_at`) WHERE "users"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ix_web_sessions_token_hash` ON `web_sessions` (`token_hash`);--> statement-breakpoint
CREATE INDEX `ix_web_sessions_user_id` ON `web_sessions` (`user_id`);
--> statement-breakpoint
CREATE TRIGGER "replies_progress_changed" AFTER UPDATE OF "version" ON "replies" BEGIN SELECT notify_progress('replies:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "replies_progress_deleted" AFTER DELETE ON "replies" BEGIN SELECT notify_progress('replies:' || OLD."id"); END
