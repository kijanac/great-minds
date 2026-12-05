CREATE TABLE `__new_pipeline_runs` (
	`id` text PRIMARY KEY,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`current_phase` text NOT NULL,
	`stages` text DEFAULT '[]' NOT NULL,
	`warnings` text DEFAULT '[]' NOT NULL,
	`outcome` text,
	`error` text,
	`compile_intent_id` text,
	`active_task_id` text,
	`active_task_type` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`completed_at` text,
	CONSTRAINT "ck_pipeline_runs_state" CHECK(("status" IN ('pending', 'running') AND "completed_at" IS NULL AND "error" IS NULL) OR ("status" = 'completed' AND "completed_at" IS NOT NULL AND "error" IS NULL) OR ("status" IN ('failed', 'cancelled') AND "completed_at" IS NOT NULL AND "error" IS NOT NULL)),
	CONSTRAINT "ck_pipeline_runs_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_pipeline_runs_trigger_type" CHECK("trigger" IN ('staged_files', 'url', 'manual')),
	CONSTRAINT "ck_pipeline_runs_status_type" CHECK("status" IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
	CONSTRAINT "ck_pipeline_runs_stages_type" CHECK(json_valid("stages")),
	CONSTRAINT "ck_pipeline_runs_warnings_type" CHECK(json_valid("warnings")),
	CONSTRAINT "ck_pipeline_runs_outcome_type" CHECK("outcome" IS NULL OR (json_valid("outcome")))
);
--> statement-breakpoint
INSERT INTO `__new_pipeline_runs`(`id`, `trigger`, `status`, `current_phase`, `stages`, `warnings`, `outcome`, `error`, `compile_intent_id`, `active_task_id`, `active_task_type`, `created_at`, `updated_at`, `completed_at`) SELECT `id`, `trigger`, `status`, `current_phase`, `stages`, `warnings`, `outcome`, `error`, `compile_intent_id`, `active_task_id`, `active_task_type`, `created_at`, `updated_at`, `completed_at` FROM `pipeline_runs`;
--> statement-breakpoint
DROP TABLE `pipeline_runs`;
--> statement-breakpoint
ALTER TABLE `__new_pipeline_runs` RENAME TO `pipeline_runs`;
--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_compile_intent_id` ON `pipeline_runs` (`compile_intent_id`);
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_changed" AFTER UPDATE OF "status", "current_phase", "stages", "warnings", "outcome", "error", "updated_at", "completed_at" ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_deleted" AFTER DELETE ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || OLD."id"); END
