CREATE TABLE `__new_compile_intents` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`pipeline_run_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`dispatched_at` text,
	`satisfied_at` text,
	CONSTRAINT `compile_intents_pipeline_run_id_fkey` FOREIGN KEY (`pipeline_run_id`) REFERENCES `pipeline_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_compile_intents_state" CHECK("satisfied_at" IS NULL OR "dispatched_at" IS NOT NULL),
	CONSTRAINT "ck_compile_intents_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_compile_intents`(`id`, `pipeline_run_id`, `created_at`, `dispatched_at`, `satisfied_at`) SELECT `id`, `pipeline_run_id`, `created_at`, `dispatched_at`, `satisfied_at` FROM `compile_intents`;
--> statement-breakpoint
DROP TABLE `compile_intents`;
--> statement-breakpoint
ALTER TABLE `__new_compile_intents` RENAME TO `compile_intents`;
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_compile_intents_one_pending` ON `compile_intents` ((1)) WHERE "compile_intents"."dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pending` ON `compile_intents` (`created_at`) WHERE "compile_intents"."dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pipeline_run_id` ON `compile_intents` (`pipeline_run_id`);
