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
CREATE TABLE `backlinks` (
	`source_article_id` text NOT NULL,
	`target_article_id` text NOT NULL,
	CONSTRAINT `backlinks_pk` PRIMARY KEY(`source_article_id`, `target_article_id`),
	CONSTRAINT `backlinks_source_article_id_fkey` FOREIGN KEY (`source_article_id`) REFERENCES `wiki_articles`(`id`) ON DELETE CASCADE,
	CONSTRAINT `backlinks_target_article_id_fkey` FOREIGN KEY (`target_article_id`) REFERENCES `wiki_articles`(`id`) ON DELETE CASCADE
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
	CONSTRAINT "ck_ideas_idea_id_present" CHECK("idea_id" IS NOT NULL),
	CONSTRAINT "ck_ideas_embedding_type" CHECK("embedding" IS NULL OR (length("embedding") = 2048))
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
	CONSTRAINT "ck_search_index_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_search_index_embedding_type" CHECK("embedding" IS NULL OR (length("embedding") = 2048))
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
	CONSTRAINT "ck_topic_proposals_embedding_type" CHECK(length("embedding") = 2048),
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
	CONSTRAINT `url_ingest_requests_source_incarnation_id_fkey` FOREIGN KEY (`source_incarnation_id`) REFERENCES `source_incarnations`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_url_ingest_requests_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE `vault_memberships` (
	`id` text PRIMARY KEY,
	`vault_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `vault_memberships_vault_id_fkey` FOREIGN KEY (`vault_id`) REFERENCES `vaults`(`id`) ON DELETE CASCADE,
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
	CONSTRAINT `vaults_owner_membership_fkey` FOREIGN KEY (`id`, `owner_id`) REFERENCES `vault_memberships`(`vault_id`, `user_id`) DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "ck_vaults_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_vaults_name_type" CHECK(length("name") <= 255)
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
CREATE INDEX `ix_compile_cache_entries_vault_id` ON `compile_cache_entries` (`vault_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ix_compile_intents_one_pending` ON `compile_intents` (`vault_id`) WHERE "compile_intents"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pending` ON `compile_intents` (`created_at`) WHERE "compile_intents"."dispatched_at" IS NULL;--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pipeline_run_id` ON `compile_intents` (`pipeline_run_id`);--> statement-breakpoint
CREATE INDEX `ix_file_ingest_batches_status_expires_at` ON `file_ingest_batches` (`status`,`expires_at`);--> statement-breakpoint
CREATE INDEX `ix_ideas_vault_id` ON `ideas` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_ideas_document_id` ON `ideas` (`document_id`);--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_vault_id` ON `pipeline_runs` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_compile_intent_id` ON `pipeline_runs` (`compile_intent_id`);--> statement-breakpoint
CREATE INDEX `ix_search_index_vault_id` ON `search_index` (`vault_id`);--> statement-breakpoint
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
CREATE INDEX `ix_vaults_owner_id` ON `vaults` (`owner_id`);--> statement-breakpoint
CREATE INDEX `ix_vaults_deleted_at` ON `vaults` (`deleted_at`) WHERE "vaults"."deleted_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `ix_wiki_articles_vault_id` ON `wiki_articles` (`vault_id`);--> statement-breakpoint
CREATE INDEX `ix_wiki_articles_render_run_id` ON `wiki_articles` (`render_run_id`) WHERE "wiki_articles"."render_run_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE search_documents (id INTEGER PRIMARY KEY, vault_id TEXT NOT NULL REFERENCES vaults (id) ON DELETE CASCADE, path TEXT NOT NULL, UNIQUE (vault_id, path));
--> statement-breakpoint
CREATE VIRTUAL TABLE search_fts USING fts5(body, doc, content='', contentless_delete=1, tokenize='porter unicode61');
--> statement-breakpoint
INSERT INTO search_fts (search_fts, rank) VALUES ('rank', 'bm25(1.0, 0.0)');
--> statement-breakpoint
CREATE TRIGGER search_index_fts_insert AFTER INSERT ON search_index BEGIN
  INSERT OR IGNORE INTO search_documents (vault_id, path) VALUES (new.vault_id, new.path);
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE vault_id = new.vault_id AND path = new.path));
END;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_delete AFTER DELETE ON search_index BEGIN
  DELETE FROM search_fts WHERE rowid = old.rowid;
END;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_update AFTER UPDATE OF body, path, vault_id ON search_index BEGIN
  DELETE FROM search_fts WHERE rowid = old.rowid;
  INSERT OR IGNORE INTO search_documents (vault_id, path) VALUES (new.vault_id, new.path);
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE vault_id = new.vault_id AND path = new.path));
END;
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_changed" AFTER UPDATE OF "status", "current_phase", "phase_status", "stages", "warnings", "outcome", "error", "updated_at", "completed_at" ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_deleted" AFTER DELETE ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || OLD."id"); END
--> statement-breakpoint
CREATE TRIGGER "vault_memberships_progress_removed" AFTER DELETE ON "vault_memberships" BEGIN SELECT notify_progress('vault_memberships:' || OLD."vault_id" || ':' || OLD."user_id"); END
--> statement-breakpoint
CREATE TRIGGER "vaults_progress_deleted" AFTER UPDATE OF "deleted_at" ON "vaults" WHEN OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL BEGIN SELECT notify_progress('vaults:' || NEW."id"); END
