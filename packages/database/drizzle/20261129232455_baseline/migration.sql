CREATE TABLE `anchors` (
	`idea_id` text NOT NULL,
	`position` integer NOT NULL,
	`claim` text NOT NULL,
	`quote` text NOT NULL,
	`chunk_index` integer,
	CONSTRAINT `anchors_pk` PRIMARY KEY(`idea_id`, `position`),
	CONSTRAINT `anchors_idea_id_fkey` FOREIGN KEY (`idea_id`) REFERENCES `ideas`(`idea_id`) ON DELETE CASCADE
);
--> statement-breakpoint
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
CREATE TABLE `backlinks` (
	`source_article_id` text NOT NULL,
	`target_article_id` text NOT NULL,
	CONSTRAINT `backlinks_pk` PRIMARY KEY(`source_article_id`, `target_article_id`),
	CONSTRAINT `backlinks_source_article_id_fkey` FOREIGN KEY (`source_article_id`) REFERENCES `wiki_articles`(`id`) ON DELETE CASCADE,
	CONSTRAINT `backlinks_target_article_id_fkey` FOREIGN KEY (`target_article_id`) REFERENCES `wiki_articles`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `cli_logins` (
	`id` text PRIMARY KEY,
	`device_code_hash` text NOT NULL,
	`user_code` text NOT NULL,
	`computer` text NOT NULL,
	`status` text NOT NULL,
	`user_id` text,
	`client_address` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`expires_at` text NOT NULL,
	CONSTRAINT `cli_logins_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_cli_logins_status" CHECK("status" in ('pending', 'approved', 'denied', 'claimed')),
	CONSTRAINT "ck_cli_logins_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_cli_logins_device_code_hash_type" CHECK(length("device_code_hash") <= 64),
	CONSTRAINT "ck_cli_logins_user_code_type" CHECK(length("user_code") <= 8)
);
--> statement-breakpoint
CREATE TABLE `compile_cache_entries` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`vault_id` text NOT NULL,
	`phase` text NOT NULL,
	`cache_key` text NOT NULL,
	`value` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `compile_cache_entries_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `compile_cache_entries_vault_id_phase_cache_key_key` UNIQUE(`vault_id`,`phase`,`cache_key`),
	CONSTRAINT "ck_compile_cache_entries_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_compile_cache_entries_value_type" CHECK(json_valid("value"))
);
--> statement-breakpoint
CREATE TABLE `compile_intents` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`vault_id` text NOT NULL,
	`pipeline_run_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`dispatched_at` text,
	`satisfied_at` text,
	CONSTRAINT `compile_intents_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `compile_intents_pipeline_run_id_fkey` FOREIGN KEY (`pipeline_run_id`) REFERENCES `pipeline_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_compile_intents_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `file_ingest_batches` (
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
	CONSTRAINT `file_ingest_batches_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_file_ingest_batches_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_file_ingest_batches_status_type" CHECK("status" IN ('uploading', 'processing', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE `file_ingest_files` (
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
	CONSTRAINT "ck_file_ingest_files_position_nonnegative" CHECK("position" >= 0),
	CONSTRAINT "ck_file_ingest_files_name_nonempty" CHECK(length("name") > 0),
	CONSTRAINT "ck_file_ingest_files_size_nonnegative" CHECK("size" >= 0),
	CONSTRAINT "ck_file_ingest_files_hash_sha256" CHECK((length("hash") = 64 AND "hash" NOT GLOB '*[^0-9a-f]*')),
	CONSTRAINT "ck_file_ingest_files_hash_type" CHECK(length("hash") <= 64),
	CONSTRAINT "ck_file_ingest_files_needs_compile_type" CHECK("needs_compile" IN (0, 1)),
	CONSTRAINT "ck_file_ingest_files_status_type" CHECK("status" IN ('pending', 'uploaded', 'processing', 'completed', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE `ideas` (
	`idea_id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`document_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`description` text NOT NULL,
	`embedding` blob,
	`embedding_model` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `ideas_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `ideas_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `source_documents`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_ideas_idea_id_present" CHECK("idea_id" IS NOT NULL)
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
CREATE TABLE `pipeline_runs` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`current_phase` text NOT NULL,
	`phase_status` text NOT NULL,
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
	CONSTRAINT `pipeline_runs_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_pipeline_runs_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_pipeline_runs_stages_type" CHECK(json_valid("stages")),
	CONSTRAINT "ck_pipeline_runs_warnings_type" CHECK(json_valid("warnings")),
	CONSTRAINT "ck_pipeline_runs_outcome_type" CHECK("outcome" IS NULL OR (json_valid("outcome")))
);
--> statement-breakpoint
CREATE TABLE `prompts` (
	`hash` text PRIMARY KEY,
	`content` text NOT NULL,
	`first_seen` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "ck_prompts_hash_present" CHECK("hash" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `refresh_tokens` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`expires_at` text NOT NULL,
	`revoked` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `refresh_tokens_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_refresh_tokens_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_refresh_tokens_token_hash_type" CHECK(length("token_hash") <= 64),
	CONSTRAINT "ck_refresh_tokens_revoked_type" CHECK("revoked" IN (0, 1))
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
	CONSTRAINT `replies_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `replies_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `replies_session_id_vault_id_fkey` FOREIGN KEY (`session_id`,`vault_id`) REFERENCES `sessions`(`id`,`vault_id`) ON DELETE CASCADE,
	CONSTRAINT "replies_status_check" CHECK("status" IN ('admitting', 'running', 'settling', 'completed', 'failed', 'stopped')),
	CONSTRAINT "replies_settlement_check" CHECK(("status" = 'settling') = ("settlement" IS NOT NULL)),
	CONSTRAINT "ck_replies_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_replies_stop_requested_type" CHECK("stop_requested" IN (0, 1)),
	CONSTRAINT "ck_replies_sources_type" CHECK(json_valid("sources")),
	CONSTRAINT "ck_replies_request_type" CHECK(json_valid("request")),
	CONSTRAINT "ck_replies_settlement_type" CHECK("settlement" IS NULL OR (json_valid("settlement")))
);
--> statement-breakpoint
CREATE TABLE `search_index` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`vault_id` text NOT NULL,
	`path` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`heading` text NOT NULL,
	`body` text NOT NULL,
	`content_hash` text NOT NULL,
	`embedding` blob,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `search_index_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `search_index_vault_id_path_chunk_index_key` UNIQUE(`vault_id`,`path`,`chunk_index`),
	CONSTRAINT "ck_search_index_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text NOT NULL,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`query` text NOT NULL,
	`origin` text,
	`history_seq` integer,
	`history_sha256` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`idempotency_key` text,
	CONSTRAINT `sessions_pk` PRIMARY KEY(`id`, `vault_id`),
	CONSTRAINT `sessions_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `sessions_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `uq_sessions_vault_idempotency` UNIQUE(`vault_id`,`idempotency_key`),
	CONSTRAINT "sessions_history_receipt_check" CHECK(("history_seq" IS NULL AND "history_sha256" IS NULL) OR ("history_seq" IS NOT NULL AND "history_sha256" IS NOT NULL AND "history_seq" BETWEEN 1 AND 9007199254740991 AND (length("history_sha256") = 64 AND "history_sha256" NOT GLOB '*[^0-9a-f]*'))),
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
CREATE TABLE `source_documents` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`incarnation_id` text NOT NULL,
	`file_path` text NOT NULL,
	`file_hash` text NOT NULL,
	`body_hash` text NOT NULL,
	`client_hash` text,
	`etag` text,
	`source_type` text NOT NULL,
	`url` text,
	`canonical_url` text,
	`origin` text,
	`provenance_session_id` text,
	`provenance_exchange_id` text,
	`provenance_session_query` text,
	`provenance_source_doc_path` text,
	`provenance_source_anchor` text,
	`provenance_anchored_to` text,
	`provenance_anchored_section` text,
	`provenance_intent` text,
	`title` text,
	`precis` text,
	`author` text,
	`published_date` text,
	`genre` text,
	`tags` text DEFAULT '[]' NOT NULL,
	`derived_extras` text DEFAULT '{}' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `source_documents_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `source_documents_incarnation_fkey` FOREIGN KEY (`incarnation_id`,`id`,`vault_id`) REFERENCES `source_incarnations`(`id`,`source_id`,`vault_id`),
	CONSTRAINT `source_documents_vault_id_file_path_key` UNIQUE(`vault_id`,`file_path`),
	CONSTRAINT "ck_source_documents_derived_extras_object" CHECK(json_type("derived_extras") = 'object'),
	CONSTRAINT "ck_source_documents_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_source_documents_tags_type" CHECK(json_valid("tags") AND json_type("tags") = 'array'),
	CONSTRAINT "ck_source_documents_derived_extras_type" CHECK(json_valid("derived_extras"))
);
--> statement-breakpoint
CREATE TABLE `source_incarnations` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`source_id` text NOT NULL,
	`vault_id` text NOT NULL,
	`file_path` text NOT NULL,
	`deleted_at` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_attempt_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `source_incarnations_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `source_incarnations_identity` UNIQUE(`id`,`source_id`,`vault_id`),
	CONSTRAINT "source_incarnations_cleanup_requires_deletion" CHECK("deleted_at" IS NOT NULL OR ("attempt_count" = 0 AND "last_attempt_at" IS NULL AND "completed_at" IS NULL)),
	CONSTRAINT "ck_source_incarnations_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `source_proposals` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text NOT NULL,
	`content_type` text NOT NULL,
	`title` text,
	`author` text,
	`dest_path` text NOT NULL,
	`source_id` text NOT NULL,
	`source_incarnation_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`reviewed_at` text,
	`completed_at` text,
	`outcome` text,
	CONSTRAINT `source_proposals_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `source_proposals_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `source_proposals_source_incarnation_id_fkey` FOREIGN KEY (`source_incarnation_id`) REFERENCES `source_incarnations`(`id`),
	CONSTRAINT "source_proposals_review_progress" CHECK(("status" <> 'PENDING' OR "reviewed_at" IS NULL) AND ("reviewed_at" IS NOT NULL OR "completed_at" IS NULL)),
	CONSTRAINT "source_proposals_outcome" CHECK(("outcome" IS NOT NULL) = ("status" = 'APPROVED' AND "completed_at" IS NOT NULL)),
	CONSTRAINT "ck_source_proposals_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_source_proposals_status_type" CHECK("status" IN ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "ck_source_proposals_content_type_type" CHECK(length("content_type") <= 50),
	CONSTRAINT "ck_source_proposals_outcome_type" CHECK("outcome" IS NULL OR ("outcome" IN ('APPLIED', 'SOURCE_ENDED')))
);
--> statement-breakpoint
CREATE TABLE `topic_candidates` (
	`vault_id` text NOT NULL,
	`lower_id` text NOT NULL,
	`higher_id` text NOT NULL,
	`similarity` real NOT NULL,
	CONSTRAINT `topic_candidates_pk` PRIMARY KEY(`lower_id`, `higher_id`),
	CONSTRAINT `topic_candidates_lower_id_fkey` FOREIGN KEY (`lower_id`) REFERENCES `topic_proposals`(`id`) ON DELETE CASCADE,
	CONSTRAINT `topic_candidates_higher_id_fkey` FOREIGN KEY (`higher_id`) REFERENCES `topic_proposals`(`id`) ON DELETE CASCADE,
	CONSTRAINT "topic_candidates_ordered" CHECK("lower_id" < "higher_id")
);
--> statement-breakpoint
CREATE TABLE `topic_links` (
	`source_topic_id` text NOT NULL,
	`target_topic_id` text NOT NULL,
	CONSTRAINT `topic_links_pk` PRIMARY KEY(`source_topic_id`, `target_topic_id`),
	CONSTRAINT `topic_links_source_topic_id_fkey` FOREIGN KEY (`source_topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE,
	CONSTRAINT `topic_links_target_topic_id_fkey` FOREIGN KEY (`target_topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `topic_membership` (
	`topic_id` text NOT NULL,
	`idea_id` text NOT NULL,
	CONSTRAINT `topic_membership_pk` PRIMARY KEY(`topic_id`, `idea_id`),
	CONSTRAINT `topic_membership_topic_id_fkey` FOREIGN KEY (`topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE,
	CONSTRAINT `topic_membership_idea_id_fkey` FOREIGN KEY (`idea_id`) REFERENCES `ideas`(`idea_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `topic_proposals` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`vault_id` text NOT NULL,
	`document_id` text NOT NULL,
	`ask_key` text NOT NULL,
	`position` integer NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`inclusion_test` text NOT NULL,
	`idea_ids` text NOT NULL,
	`embedding` blob NOT NULL,
	`paired` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `topic_proposals_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `topic_proposals_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `source_documents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `topic_proposals_document_answer_position_key` UNIQUE(`document_id`,`ask_key`,`position`),
	CONSTRAINT "ck_topic_proposals_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_topic_proposals_idea_ids_type" CHECK(json_valid("idea_ids") AND json_type("idea_ids") = 'array'),
	CONSTRAINT "ck_topic_proposals_paired_type" CHECK("paired" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `topic_related` (
	`topic_id` text NOT NULL,
	`related_topic_id` text NOT NULL,
	`shared_documents` integer NOT NULL,
	`jaccard` real NOT NULL,
	CONSTRAINT `topic_related_pk` PRIMARY KEY(`topic_id`, `related_topic_id`),
	CONSTRAINT `topic_related_topic_id_fkey` FOREIGN KEY (`topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE,
	CONSTRAINT `topic_related_related_topic_id_fkey` FOREIGN KEY (`related_topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `topics` (
	`topic_id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`slug` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`article_status` text DEFAULT 'no_article' NOT NULL,
	`compiled_from_hash` text,
	`rendered_from_hash` text,
	`supersedes` text,
	`superseded_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `topics_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `topics_vault_id_slug_key` UNIQUE(`vault_id`,`slug`),
	CONSTRAINT "ck_topics_article_status" CHECK("article_status" in ('no_article', 'rendered', 'needs_revision', 'archived')),
	CONSTRAINT "ck_topics_topic_id_present" CHECK("topic_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `url_ingest_requests` (
	`id` text PRIMARY KEY,
	`created_by` text NOT NULL,
	`canonical_url` text NOT NULL,
	`source_incarnation_id` text,
	`origin` text,
	`dispatched_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `url_ingest_requests_id_fkey` FOREIGN KEY (`id`) REFERENCES `pipeline_runs`(`id`) ON DELETE CASCADE,
	CONSTRAINT `url_ingest_requests_created_by_fkey` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `url_ingest_requests_source_incarnation_id_fkey` FOREIGN KEY (`source_incarnation_id`) REFERENCES `source_incarnations`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_url_ingest_requests_id_present" CHECK("id" IS NOT NULL)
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
	`email` text NOT NULL,
	`sponsored` integer DEFAULT false NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	CONSTRAINT "ck_users_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_users_email_type" CHECK(length("email") <= 320),
	CONSTRAINT "ck_users_sponsored_type" CHECK("sponsored" IN (0, 1))
);
--> statement-breakpoint
CREATE TABLE `vault_memberships` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `vault_memberships_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `vault_memberships_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `vault_memberships_vault_id_user_id_key` UNIQUE(`vault_id`,`user_id`),
	CONSTRAINT "ck_vault_memberships_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_vault_memberships_role_type" CHECK("role" IN ('EDITOR', 'VIEWER'))
);
--> statement-breakpoint
CREATE TABLE `vaults` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`owner_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	CONSTRAINT `vaults_owner_id_fkey` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT `vaults_owner_membership_fkey` FOREIGN KEY (`id`, `owner_id`) REFERENCES `vault_memberships`(`vault_id`, `user_id`) DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "ck_vaults_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_vaults_name_type" CHECK(length("name") <= 255)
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
CREATE TABLE `wiki_articles` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`topic_id` text NOT NULL CONSTRAINT `wiki_articles_topic_id_key` UNIQUE,
	`file_path` text NOT NULL,
	`file_hash` text NOT NULL,
	`body_hash` text NOT NULL,
	`title` text NOT NULL,
	`precis` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`render_run_id` text,
	`added_run_id` text,
	`changed_run_id` text,
	`archived_run_id` text,
	`archived` integer DEFAULT false NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	CONSTRAINT `wiki_articles_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
	CONSTRAINT `wiki_articles_topic_id_fkey` FOREIGN KEY (`topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_wiki_articles_render_run_id_pipeline_runs` FOREIGN KEY (`render_run_id`) REFERENCES `pipeline_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_wiki_articles_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_wiki_articles_archived_type" CHECK("archived" IN (0, 1)),
	CONSTRAINT "ck_wiki_articles_tags_type" CHECK(json_valid("tags") AND json_type("tags") = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_api_keys_key_hash` ON `api_keys` (`key_hash`);--> statement-breakpoint
CREATE INDEX `ix_auth_codes_email_created_at` ON `auth_codes` (`email`,`created_at`);--> statement-breakpoint
CREATE INDEX `ix_auth_codes_client_address_created_at` ON `auth_codes` (`client_address`,`created_at`) WHERE "auth_codes"."client_address" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ix_cli_logins_device_code_hash` ON `cli_logins` (`device_code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_cli_logins_pending_user_code` ON `cli_logins` (`user_code`) WHERE "cli_logins"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `ix_cli_logins_client_address_created_at` ON `cli_logins` (`client_address`,`created_at`) WHERE "cli_logins"."client_address" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_compile_cache_entries_vault_id` ON `compile_cache_entries` (`vault_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_compile_intents_one_pending` ON `compile_intents` (`vault_id`) WHERE "compile_intents"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pending` ON `compile_intents` (`created_at`) WHERE "compile_intents"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pipeline_run_id` ON `compile_intents` (`pipeline_run_id`);--> statement-breakpoint
CREATE INDEX `ix_file_ingest_batches_status_expires_at` ON `file_ingest_batches` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `ix_ideas_vault_id` ON `ideas` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_ideas_document_id` ON `ideas` (`document_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_llm_cost_events_query_correlation` ON `llm_cost_events` (`event_type`,`correlation_id`) WHERE "llm_cost_events"."event_type" = 'query.stream' AND "llm_cost_events"."correlation_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_vault_id` ON `pipeline_runs` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_compile_intent_id` ON `pipeline_runs` (`compile_intent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_refresh_tokens_token_hash` ON `refresh_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `ix_replies_vault_id` ON `replies` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_user_id` ON `replies` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_session_id` ON `replies` (`session_id`);--> statement-breakpoint
CREATE INDEX `ix_replies_pending_dispatch` ON `replies` (`created_at`) WHERE "replies"."status" = 'running' AND "replies"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_replies_pending_settlement` ON `replies` (`created_at`) WHERE "replies"."status" = 'settling';--> statement-breakpoint
CREATE INDEX `ix_replies_pending_admission` ON `replies` (`created_at`) WHERE "replies"."status" = 'admitting';--> statement-breakpoint
CREATE UNIQUE INDEX `uq_replies_live_session` ON `replies` (`vault_id`,`session_id`) WHERE "replies"."status" IN ('admitting', 'running', 'settling');--> statement-breakpoint
CREATE INDEX `ix_search_index_vault_id` ON `search_index` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_updated_at` ON `sessions` (`updated_at`);--> statement-breakpoint
CREATE INDEX `ix_sessions_user_id` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_vault_id` ON `sessions` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_doc_path` ON `sessions` (("origin"->>'doc_path')) WHERE "sessions"."origin" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_sessions_origin_session_id` ON `sessions` (("origin"->>'session_id')) WHERE "sessions"."origin"->>'kind' = 'answer';--> statement-breakpoint
CREATE UNIQUE INDEX `ix_shares_token` ON `shares` (`token`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_shares_active_subject` ON `shares` (`created_by`,`subject_kind`,`subject_id`) WHERE "shares"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_source_documents_vault_canonical_url` ON `source_documents` (`vault_id`,`canonical_url`) WHERE "source_documents"."canonical_url" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_source_documents_vault_client_hash` ON `source_documents` (`vault_id`,`client_hash`) WHERE "source_documents"."client_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_source_documents_vault_id` ON `source_documents` (`vault_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `source_incarnations_active_source` ON `source_incarnations` (`source_id`) WHERE "source_incarnations"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `source_incarnations_active_path` ON `source_incarnations` (`vault_id`,`file_path`) WHERE "source_incarnations"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX `source_incarnations_pending_cleanup` ON `source_incarnations` (`deleted_at`) WHERE "source_incarnations"."deleted_at" IS NOT NULL AND "source_incarnations"."completed_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_source_proposals_source_id` ON `source_proposals` (`source_id`);--> statement-breakpoint
CREATE INDEX `ix_source_proposals_vault_id` ON `source_proposals` (`vault_id`);--> statement-breakpoint
CREATE INDEX `source_proposals_unfinished_review` ON `source_proposals` (`reviewed_at`) WHERE "source_proposals"."reviewed_at" IS NOT NULL AND "source_proposals"."completed_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_topic_candidates_vault_id` ON `topic_candidates` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_topic_candidates_higher_id` ON `topic_candidates` (`higher_id`);--> statement-breakpoint
CREATE INDEX `ix_topic_proposals_vault_id` ON `topic_proposals` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_topics_vault_id` ON `topics` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_url_ingest_requests_pending` ON `url_ingest_requests` (`created_at`) WHERE "url_ingest_requests"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_user_documents_user_id` ON `user_documents` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_users_email` ON `users` (`email`);--> statement-breakpoint
CREATE INDEX `ix_users_deleted_at` ON `users` (`deleted_at`) WHERE "users"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_vaults_owner_id` ON `vaults` (`owner_id`);--> statement-breakpoint
CREATE INDEX `ix_vaults_deleted_at` ON `vaults` (`deleted_at`) WHERE "vaults"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_wiki_articles_vault_id` ON `wiki_articles` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_wiki_articles_render_run_id` ON `wiki_articles` (`render_run_id`) WHERE "wiki_articles"."render_run_id" IS NOT NULL;