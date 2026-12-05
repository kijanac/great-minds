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
	CONSTRAINT "ck_replies_state" CHECK((("status" = 'failed') = ("error" IS NOT NULL)) AND ("status" <> 'admitting' OR ("dispatched_at" IS NULL AND "active_generation_step" IS NULL)) AND ("active_generation_step" IS NULL OR "status" IN ('running', 'settling'))),
	CONSTRAINT "ck_replies_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_replies_stop_requested_type" CHECK("stop_requested" IN (0, 1)),
	CONSTRAINT "ck_replies_sources_type" CHECK(json_valid("sources")),
	CONSTRAINT "ck_replies_request_type" CHECK(json_valid("request")),
	CONSTRAINT "ck_replies_settlement_type" CHECK("settlement" IS NULL OR (json_valid("settlement")))
);
--> statement-breakpoint
INSERT INTO `__new_replies`(`id`, `vault_id`, `user_id`, `session_id`, `status`, `stop_requested`, `answer`, `sources`, `error`, `version`, `request`, `settlement`, `dispatched_at`, `generation_cursor`, `active_generation_step`, `created_at`, `updated_at`) SELECT `id`, `vault_id`, `user_id`, `session_id`, `status`, `stop_requested`, `answer`, `sources`, `error`, `version`, `request`, `settlement`, `dispatched_at`, `generation_cursor`, `active_generation_step`, `created_at`, `updated_at` FROM `replies`;
--> statement-breakpoint
DROP TABLE `replies`;
--> statement-breakpoint
ALTER TABLE `__new_replies` RENAME TO `replies`;
--> statement-breakpoint
CREATE INDEX `ix_replies_vault_id` ON `replies` (`vault_id`);
--> statement-breakpoint
CREATE INDEX `ix_replies_user_id` ON `replies` (`user_id`);
--> statement-breakpoint
CREATE INDEX `ix_replies_session_id` ON `replies` (`session_id`);
--> statement-breakpoint
CREATE INDEX `ix_replies_pending_dispatch` ON `replies` (`created_at`) WHERE "replies"."status" = 'running' AND "replies"."dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_replies_pending_settlement` ON `replies` (`created_at`) WHERE "replies"."status" = 'settling';
--> statement-breakpoint
CREATE INDEX `ix_replies_pending_admission` ON `replies` (`created_at`) WHERE "replies"."status" = 'admitting';
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_replies_live_session` ON `replies` (`session_id`) WHERE "replies"."status" IN ('admitting', 'running', 'settling');
--> statement-breakpoint
CREATE TRIGGER "replies_progress_changed" AFTER UPDATE OF "version" ON "replies" BEGIN SELECT notify_progress('replies:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "replies_progress_deleted" AFTER DELETE ON "replies" BEGIN SELECT notify_progress('replies:' || OLD."id"); END
