PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sessions` (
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
INSERT INTO `__new_sessions`(`id`, `vault_id`, `user_id`, `query`, `origin`, `history_seq`, `history_sha256`, `created_at`, `updated_at`, `idempotency_key`) SELECT `id`, `vault_id`, `user_id`, `query`, `origin`, `history_seq`, `history_sha256`, `created_at`, `updated_at`, `idempotency_key` FROM `sessions`;--> statement-breakpoint
DROP TABLE `sessions`;--> statement-breakpoint
ALTER TABLE `__new_sessions` RENAME TO `sessions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_replies` (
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
INSERT INTO `__new_replies`(`id`, `vault_id`, `user_id`, `session_id`, `status`, `stop_requested`, `answer`, `sources`, `error`, `version`, `request`, `settlement`, `dispatched_at`, `generation_cursor`, `active_generation_step`, `created_at`, `updated_at`) SELECT `id`, `vault_id`, `user_id`, `session_id`, `status`, `stop_requested`, `answer`, `sources`, `error`, `version`, `request`, `settlement`, `dispatched_at`, `generation_cursor`, `active_generation_step`, `created_at`, `updated_at` FROM `replies`;--> statement-breakpoint
DROP TABLE `replies`;--> statement-breakpoint
ALTER TABLE `__new_replies` RENAME TO `replies`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ix_sessions_updated_at` ON `sessions` (`updated_at`);--> statement-breakpoint
CREATE INDEX `ix_sessions_user_id` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_vault_id` ON `sessions` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_doc_path` ON `sessions` (("origin"->>'doc_path')) WHERE "sessions"."origin" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_session_id` ON `sessions` (("origin"->>'session_id')) WHERE "sessions"."origin"->>'kind' = 'answer';--> statement-breakpoint
CREATE INDEX `ix_replies_vault_id` ON `replies` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_user_id` ON `replies` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_session_id` ON `replies` (`session_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_pending_dispatch` ON `replies` (`created_at`) WHERE "replies"."status" = 'running' AND "replies"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_replies_pending_settlement` ON `replies` (`created_at`) WHERE "replies"."status" = 'settling';--> statement-breakpoint
CREATE INDEX `ix_replies_pending_admission` ON `replies` (`created_at`) WHERE "replies"."status" = 'admitting';--> statement-breakpoint
CREATE UNIQUE INDEX `uq_replies_live_session` ON `replies` (`session_id`) WHERE "replies"."status" IN ('admitting', 'running', 'settling');--> statement-breakpoint
CREATE TRIGGER "replies_progress_changed" AFTER UPDATE OF "version" ON "replies" BEGIN SELECT notify_progress('replies:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "replies_progress_deleted" AFTER DELETE ON "replies" BEGIN SELECT notify_progress('replies:' || OLD."id"); END
