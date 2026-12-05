CREATE TABLE `__new_file_ingest_batches` (
	`id` text PRIMARY KEY,
	`created_by` text NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`expires_at` text NOT NULL,
	`committed_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `file_ingest_batches_id_fkey` FOREIGN KEY (`id`) REFERENCES `pipeline_runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_file_ingest_batches_state" CHECK(("status" = 'uploading' AND "committed_at" IS NULL AND "completed_at" IS NULL AND "error" IS NULL) OR ("status" = 'processing' AND "committed_at" IS NOT NULL AND "completed_at" IS NULL AND "error" IS NULL) OR ("status" = 'completed' AND "committed_at" IS NOT NULL AND "completed_at" IS NOT NULL AND "error" IS NULL) OR ("status" IN ('failed', 'cancelled') AND "completed_at" IS NOT NULL AND "error" IS NOT NULL)),
	CONSTRAINT "ck_file_ingest_batches_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_file_ingest_batches_status_type" CHECK("status" IN ('uploading', 'processing', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
INSERT INTO `__new_file_ingest_batches`(`id`, `created_by`, `status`, `error`, `expires_at`, `committed_at`, `completed_at`, `created_at`, `updated_at`) SELECT `id`, `created_by`, `status`, `error`, `expires_at`, `committed_at`, `completed_at`, `created_at`, `updated_at` FROM `file_ingest_batches`;
--> statement-breakpoint
DROP TABLE `file_ingest_batches`;
--> statement-breakpoint
ALTER TABLE `__new_file_ingest_batches` RENAME TO `file_ingest_batches`;
--> statement-breakpoint
CREATE TABLE `__new_file_ingest_files` (
	`batch_id` text NOT NULL,
	`hash` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`size` integer NOT NULL,
	`mimetype` text NOT NULL,
	`needs_compile` integer NOT NULL,
	`source_incarnation_id` text,
	`status` text NOT NULL,
	`error` text,
	`uploaded_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `file_ingest_files_pk` PRIMARY KEY(`batch_id`, `hash`),
	CONSTRAINT `file_ingest_files_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `file_ingest_batches`(`id`) ON DELETE CASCADE,
	CONSTRAINT `file_ingest_files_source_incarnation_id_fkey` FOREIGN KEY (`source_incarnation_id`) REFERENCES `source_incarnations`(`id`) ON DELETE CASCADE,
	CONSTRAINT `uq_file_ingest_files_batch_position` UNIQUE(`batch_id`,`position`),
	CONSTRAINT "ck_file_ingest_files_state" CHECK(("status" = 'pending' AND "uploaded_at" IS NULL AND "completed_at" IS NULL AND "error" IS NULL) OR ("status" IN ('uploaded', 'processing') AND "uploaded_at" IS NOT NULL AND "completed_at" IS NULL AND "error" IS NULL) OR ("status" = 'completed' AND "uploaded_at" IS NOT NULL AND "completed_at" IS NOT NULL AND "error" IS NULL) OR ("status" IN ('failed', 'cancelled') AND "completed_at" IS NOT NULL AND "error" IS NOT NULL)),
	CONSTRAINT "ck_file_ingest_files_position_nonnegative" CHECK("position" >= 0),
	CONSTRAINT "ck_file_ingest_files_name_nonempty" CHECK(length("name") > 0),
	CONSTRAINT "ck_file_ingest_files_size_nonnegative" CHECK("size" >= 0),
	CONSTRAINT "ck_file_ingest_files_hash_sha256" CHECK((length("hash") = 64 AND "hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "ck_file_ingest_files_hash_type" CHECK(length("hash") <= 64),
	CONSTRAINT "ck_file_ingest_files_needs_compile_type" CHECK("needs_compile" IN (0, 1)),
	CONSTRAINT "ck_file_ingest_files_status_type" CHECK("status" IN ('pending', 'uploaded', 'processing', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
INSERT INTO `__new_file_ingest_files`(`batch_id`, `hash`, `position`, `name`, `size`, `mimetype`, `needs_compile`, `source_incarnation_id`, `status`, `error`, `uploaded_at`, `completed_at`, `created_at`, `updated_at`) SELECT `batch_id`, `hash`, `position`, `name`, `size`, `mimetype`, `needs_compile`, `source_incarnation_id`, `status`, `error`, `uploaded_at`, `completed_at`, `created_at`, `updated_at` FROM `file_ingest_files`;
--> statement-breakpoint
DROP TABLE `file_ingest_files`;
--> statement-breakpoint
ALTER TABLE `__new_file_ingest_files` RENAME TO `file_ingest_files`;
--> statement-breakpoint
CREATE INDEX `ix_file_ingest_batches_status_expires_at` ON `file_ingest_batches` (`status`,`expires_at`);
