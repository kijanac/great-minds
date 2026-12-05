DROP TRIGGER search_index_fts_insert;
--> statement-breakpoint
DROP TRIGGER search_index_fts_delete;
--> statement-breakpoint
DROP TRIGGER search_index_fts_update;
--> statement-breakpoint
DROP TRIGGER source_documents_tags_insert;
--> statement-breakpoint
DROP TRIGGER source_documents_tags_update;
--> statement-breakpoint
DROP TRIGGER source_documents_text_insert;
--> statement-breakpoint
DROP TRIGGER source_documents_text_delete;
--> statement-breakpoint
DROP TRIGGER source_documents_text_update;
--> statement-breakpoint
DROP TRIGGER "pipeline_runs_progress_changed";
--> statement-breakpoint
DROP TRIGGER "pipeline_runs_progress_deleted";
--> statement-breakpoint
DROP TRIGGER "vault_memberships_progress_removed";
--> statement-breakpoint
DROP TRIGGER "vaults_progress_deleted";
--> statement-breakpoint
CREATE TABLE __new_search_documents (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE);
--> statement-breakpoint
INSERT INTO __new_search_documents (id, path) SELECT id, path FROM search_documents;
--> statement-breakpoint
DROP TABLE search_documents;
--> statement-breakpoint
ALTER TABLE __new_search_documents RENAME TO search_documents;
--> statement-breakpoint
CREATE TABLE `__new_compile_cache_entries` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`phase` text NOT NULL,
	`cache_key` text NOT NULL,
	`value` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `compile_cache_entries_phase_cache_key_key` UNIQUE(`phase`,`cache_key`),
	CONSTRAINT "ck_compile_cache_entries_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_compile_cache_entries_value_type" CHECK(json_valid("value"))
);
--> statement-breakpoint
INSERT INTO `__new_compile_cache_entries`(`id`, `phase`, `cache_key`, `value`, `created_at`) SELECT `id`, `phase`, `cache_key`, `value`, `created_at` FROM `compile_cache_entries`;
--> statement-breakpoint
DROP TABLE `compile_cache_entries`;
--> statement-breakpoint
ALTER TABLE `__new_compile_cache_entries` RENAME TO `compile_cache_entries`;
--> statement-breakpoint
CREATE TABLE `__new_search_index` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`path` text NOT NULL,
	`chunk_index` integer NOT NULL,
	`heading` text NOT NULL,
	`body` text NOT NULL,
	`content_hash` text NOT NULL,
	`embedding` blob,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `search_index_path_chunk_index_key` UNIQUE(`path`,`chunk_index`),
	CONSTRAINT "ck_search_index_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_search_index_embedding_type" CHECK("embedding" IS NULL OR (length("embedding") = 2048))
);
--> statement-breakpoint
INSERT INTO `__new_search_index`(`rowid`, `id`, `path`, `chunk_index`, `heading`, `body`, `content_hash`, `embedding`, `updated_at`) SELECT `rowid`, `id`, `path`, `chunk_index`, `heading`, `body`, `content_hash`, `embedding`, `updated_at` FROM `search_index`;
--> statement-breakpoint
DROP TABLE `search_index`;
--> statement-breakpoint
ALTER TABLE `__new_search_index` RENAME TO `search_index`;
--> statement-breakpoint
CREATE TABLE `__new_source_documents` (
	`id` text PRIMARY KEY,
	`incarnation_id` text NOT NULL,
	`file_path` text NOT NULL CONSTRAINT `source_documents_file_path_key` UNIQUE,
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
	CONSTRAINT `source_documents_incarnation_fkey` FOREIGN KEY (`incarnation_id`,`id`) REFERENCES `source_incarnations`(`id`,`source_id`),
	CONSTRAINT "ck_source_documents_derived_extras_object" CHECK(json_type("derived_extras") = 'object'),
	CONSTRAINT "ck_source_documents_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_source_documents_tags_type" CHECK(json_valid("tags") AND json_type("tags") = 'array'),
	CONSTRAINT "ck_source_documents_derived_extras_type" CHECK(json_valid("derived_extras"))
);
--> statement-breakpoint
INSERT INTO `__new_source_documents`(`rowid`, `id`, `incarnation_id`, `file_path`, `file_hash`, `body_hash`, `client_hash`, `etag`, `source_type`, `url`, `canonical_url`, `origin`, `provenance_session_id`, `provenance_exchange_id`, `provenance_session_query`, `provenance_source_doc_path`, `provenance_source_anchor`, `provenance_anchored_to`, `provenance_anchored_section`, `provenance_intent`, `title`, `precis`, `author`, `published_date`, `genre`, `tags`, `derived_extras`, `created_at`, `updated_at`) SELECT `rowid`, `id`, `incarnation_id`, `file_path`, `file_hash`, `body_hash`, `client_hash`, `etag`, `source_type`, `url`, `canonical_url`, `origin`, `provenance_session_id`, `provenance_exchange_id`, `provenance_session_query`, `provenance_source_doc_path`, `provenance_source_anchor`, `provenance_anchored_to`, `provenance_anchored_section`, `provenance_intent`, `title`, `precis`, `author`, `published_date`, `genre`, `tags`, `derived_extras`, `created_at`, `updated_at` FROM `source_documents`;
--> statement-breakpoint
DROP TABLE `source_documents`;
--> statement-breakpoint
ALTER TABLE `__new_source_documents` RENAME TO `source_documents`;
--> statement-breakpoint
CREATE TABLE `__new_topics` (
	`topic_id` text PRIMARY KEY,
	`slug` text NOT NULL CONSTRAINT `topics_slug_key` UNIQUE,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`article_status` text DEFAULT 'no_article' NOT NULL,
	`compiled_from_hash` text,
	`rendered_from_hash` text,
	`supersedes` text,
	`superseded_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "ck_topics_article_status" CHECK("article_status" in ('no_article', 'rendered', 'needs_revision', 'archived')),
	CONSTRAINT "ck_topics_topic_id_present" CHECK("topic_id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_topics`(`topic_id`, `slug`, `title`, `description`, `article_status`, `compiled_from_hash`, `rendered_from_hash`, `supersedes`, `superseded_by`, `created_at`, `updated_at`) SELECT `topic_id`, `slug`, `title`, `description`, `article_status`, `compiled_from_hash`, `rendered_from_hash`, `supersedes`, `superseded_by`, `created_at`, `updated_at` FROM `topics`;
--> statement-breakpoint
DROP TABLE `topics`;
--> statement-breakpoint
ALTER TABLE `__new_topics` RENAME TO `topics`;
--> statement-breakpoint
CREATE TABLE `__new_vault_memberships` (
	`id` text PRIMARY KEY,
	`user_id` text NOT NULL CONSTRAINT `vault_memberships_user_id_key` UNIQUE,
	`role` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT "ck_vault_memberships_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_vault_memberships_role_type" CHECK("role" IN ('EDITOR', 'VIEWER'))
);
--> statement-breakpoint
INSERT INTO `__new_vault_memberships`(`id`, `user_id`, `role`, `created_at`) SELECT `id`, `user_id`, `role`, `created_at` FROM `vault_memberships`;
--> statement-breakpoint
DROP TABLE `vault_memberships`;
--> statement-breakpoint
ALTER TABLE `__new_vault_memberships` RENAME TO `vault_memberships`;
--> statement-breakpoint
CREATE TABLE `__new_compile_intents` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`pipeline_run_id` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`dispatched_at` text,
	`satisfied_at` text,
	CONSTRAINT `compile_intents_pipeline_run_id_fkey` FOREIGN KEY (`pipeline_run_id`) REFERENCES `pipeline_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_compile_intents_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_compile_intents`(`id`, `pipeline_run_id`, `created_at`, `dispatched_at`, `satisfied_at`) SELECT `id`, `pipeline_run_id`, `created_at`, `dispatched_at`, `satisfied_at` FROM `compile_intents`;
--> statement-breakpoint
DROP TABLE `compile_intents`;
--> statement-breakpoint
ALTER TABLE `__new_compile_intents` RENAME TO `compile_intents`;
--> statement-breakpoint
CREATE TABLE `__new_ideas` (
	`idea_id` text PRIMARY KEY,
	`document_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`description` text NOT NULL,
	`embedding` blob,
	`embedding_model` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `ideas_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `source_documents`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_ideas_idea_id_present" CHECK("idea_id" IS NOT NULL),
	CONSTRAINT "ck_ideas_embedding_type" CHECK("embedding" IS NULL OR (length("embedding") = 2048))
);
--> statement-breakpoint
INSERT INTO `__new_ideas`(`idea_id`, `document_id`, `kind`, `label`, `description`, `embedding`, `embedding_model`, `created_at`) SELECT `idea_id`, `document_id`, `kind`, `label`, `description`, `embedding`, `embedding_model`, `created_at` FROM `ideas`;
--> statement-breakpoint
DROP TABLE `ideas`;
--> statement-breakpoint
ALTER TABLE `__new_ideas` RENAME TO `ideas`;
--> statement-breakpoint
CREATE TABLE `__new_pipeline_runs` (
	`id` text PRIMARY KEY,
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
	CONSTRAINT "ck_pipeline_runs_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_pipeline_runs_stages_type" CHECK(json_valid("stages")),
	CONSTRAINT "ck_pipeline_runs_warnings_type" CHECK(json_valid("warnings")),
	CONSTRAINT "ck_pipeline_runs_outcome_type" CHECK("outcome" IS NULL OR (json_valid("outcome")))
);
--> statement-breakpoint
INSERT INTO `__new_pipeline_runs`(`id`, `trigger`, `status`, `current_phase`, `phase_status`, `stages`, `warnings`, `outcome`, `error`, `compile_intent_id`, `active_task_id`, `active_task_type`, `created_at`, `updated_at`, `completed_at`) SELECT `id`, `trigger`, `status`, `current_phase`, `phase_status`, `stages`, `warnings`, `outcome`, `error`, `compile_intent_id`, `active_task_id`, `active_task_type`, `created_at`, `updated_at`, `completed_at` FROM `pipeline_runs`;
--> statement-breakpoint
DROP TABLE `pipeline_runs`;
--> statement-breakpoint
ALTER TABLE `__new_pipeline_runs` RENAME TO `pipeline_runs`;
--> statement-breakpoint
CREATE TABLE `__new_source_incarnations` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
	`source_id` text NOT NULL,
	`file_path` text NOT NULL,
	`deleted_at` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_attempt_at` text,
	`completed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	CONSTRAINT `source_incarnations_identity` UNIQUE(`id`,`source_id`),
	CONSTRAINT "source_incarnations_cleanup_requires_deletion" CHECK("deleted_at" IS NOT NULL OR ("attempt_count" = 0 AND "last_attempt_at" IS NULL AND "completed_at" IS NULL)),
	CONSTRAINT "ck_source_incarnations_id_present" CHECK("id" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_source_incarnations`(`id`, `source_id`, `file_path`, `deleted_at`, `attempt_count`, `last_attempt_at`, `completed_at`, `created_at`, `updated_at`) SELECT `id`, `source_id`, `file_path`, `deleted_at`, `attempt_count`, `last_attempt_at`, `completed_at`, `created_at`, `updated_at` FROM `source_incarnations`;
--> statement-breakpoint
DROP TABLE `source_incarnations`;
--> statement-breakpoint
ALTER TABLE `__new_source_incarnations` RENAME TO `source_incarnations`;
--> statement-breakpoint
CREATE TABLE `__new_source_proposals` (
	`id` text PRIMARY KEY,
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
	CONSTRAINT `source_proposals_source_incarnation_id_fkey` FOREIGN KEY (`source_incarnation_id`) REFERENCES `source_incarnations`(`id`),
	CONSTRAINT "source_proposals_review_progress" CHECK(("status" <> 'PENDING' OR "reviewed_at" IS NULL) AND ("reviewed_at" IS NOT NULL OR "completed_at" IS NULL)),
	CONSTRAINT "source_proposals_outcome" CHECK(("outcome" IS NOT NULL) = ("status" = 'APPROVED' AND "completed_at" IS NOT NULL)),
	CONSTRAINT "ck_source_proposals_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_source_proposals_status_type" CHECK("status" IN ('PENDING', 'APPROVED', 'REJECTED')),
	CONSTRAINT "ck_source_proposals_content_type_type" CHECK(length("content_type") <= 50),
	CONSTRAINT "ck_source_proposals_outcome_type" CHECK("outcome" IS NULL OR ("outcome" IN ('APPLIED', 'SOURCE_ENDED')))
);
--> statement-breakpoint
INSERT INTO `__new_source_proposals`(`id`, `user_id`, `status`, `content_type`, `title`, `author`, `dest_path`, `source_id`, `source_incarnation_id`, `created_at`, `reviewed_at`, `completed_at`, `outcome`) SELECT `id`, `user_id`, `status`, `content_type`, `title`, `author`, `dest_path`, `source_id`, `source_incarnation_id`, `created_at`, `reviewed_at`, `completed_at`, `outcome` FROM `source_proposals`;
--> statement-breakpoint
DROP TABLE `source_proposals`;
--> statement-breakpoint
ALTER TABLE `__new_source_proposals` RENAME TO `source_proposals`;
--> statement-breakpoint
CREATE TABLE `__new_topic_proposals` (
	`id` text PRIMARY KEY DEFAULT (lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6))))),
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
	CONSTRAINT `topic_proposals_document_id_fkey` FOREIGN KEY (`document_id`) REFERENCES `source_documents`(`id`) ON DELETE CASCADE,
	CONSTRAINT `topic_proposals_document_answer_position_key` UNIQUE(`document_id`,`ask_key`,`position`),
	CONSTRAINT "ck_topic_proposals_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_topic_proposals_idea_ids_type" CHECK(json_valid("idea_ids") AND json_type("idea_ids") = 'array'),
	CONSTRAINT "ck_topic_proposals_embedding_type" CHECK(length("embedding") = 2048),
	CONSTRAINT "ck_topic_proposals_paired_type" CHECK("paired" IN (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_topic_proposals`(`id`, `document_id`, `ask_key`, `position`, `title`, `description`, `inclusion_test`, `idea_ids`, `embedding`, `paired`, `created_at`) SELECT `id`, `document_id`, `ask_key`, `position`, `title`, `description`, `inclusion_test`, `idea_ids`, `embedding`, `paired`, `created_at` FROM `topic_proposals`;
--> statement-breakpoint
DROP TABLE `topic_proposals`;
--> statement-breakpoint
ALTER TABLE `__new_topic_proposals` RENAME TO `topic_proposals`;
--> statement-breakpoint
CREATE TABLE `__new_wiki_articles` (
	`id` text PRIMARY KEY,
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
	CONSTRAINT `wiki_articles_topic_id_fkey` FOREIGN KEY (`topic_id`) REFERENCES `topics`(`topic_id`) ON DELETE CASCADE,
	CONSTRAINT `fk_wiki_articles_render_run_id_pipeline_runs` FOREIGN KEY (`render_run_id`) REFERENCES `pipeline_runs`(`id`) ON DELETE SET NULL,
	CONSTRAINT "ck_wiki_articles_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_wiki_articles_archived_type" CHECK("archived" IN (0, 1)),
	CONSTRAINT "ck_wiki_articles_tags_type" CHECK(json_valid("tags") AND json_type("tags") = 'array')
);
--> statement-breakpoint
INSERT INTO `__new_wiki_articles`(`id`, `topic_id`, `file_path`, `file_hash`, `body_hash`, `title`, `precis`, `created_at`, `updated_at`, `render_run_id`, `added_run_id`, `changed_run_id`, `archived_run_id`, `archived`, `tags`) SELECT `id`, `topic_id`, `file_path`, `file_hash`, `body_hash`, `title`, `precis`, `created_at`, `updated_at`, `render_run_id`, `added_run_id`, `changed_run_id`, `archived_run_id`, `archived`, `tags` FROM `wiki_articles`;
--> statement-breakpoint
DROP TABLE `wiki_articles`;
--> statement-breakpoint
ALTER TABLE `__new_wiki_articles` RENAME TO `wiki_articles`;
--> statement-breakpoint
DROP INDEX IF EXISTS `uq_source_documents_vault_canonical_url`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_source_documents_vault_client_hash`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_source_documents_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_compile_cache_entries_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_ideas_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_pipeline_runs_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_search_index_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_source_proposals_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_topic_candidates_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_topic_proposals_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_topics_vault_id`;
--> statement-breakpoint
DROP INDEX IF EXISTS `ix_wiki_articles_vault_id`;
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_source_documents_canonical_url` ON `source_documents` (`canonical_url`) WHERE "source_documents"."canonical_url" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `ix_source_documents_client_hash` ON `source_documents` (`client_hash`) WHERE "source_documents"."client_hash" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `ix_compile_intents_one_pending` ON `compile_intents` ((1)) WHERE "compile_intents"."dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pending` ON `compile_intents` (`created_at`) WHERE "compile_intents"."dispatched_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_compile_intents_pipeline_run_id` ON `compile_intents` (`pipeline_run_id`);
--> statement-breakpoint
CREATE INDEX `ix_ideas_document_id` ON `ideas` (`document_id`);
--> statement-breakpoint
CREATE INDEX `ix_pipeline_runs_compile_intent_id` ON `pipeline_runs` (`compile_intent_id`);
--> statement-breakpoint
CREATE UNIQUE INDEX `source_incarnations_active_source` ON `source_incarnations` (`source_id`) WHERE "source_incarnations"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `source_incarnations_active_path` ON `source_incarnations` (`file_path`) WHERE "source_incarnations"."deleted_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `source_incarnations_pending_cleanup` ON `source_incarnations` (`deleted_at`) WHERE "source_incarnations"."deleted_at" IS NOT NULL AND "source_incarnations"."completed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_source_proposals_source_id` ON `source_proposals` (`source_id`);
--> statement-breakpoint
CREATE INDEX `source_proposals_unfinished_review` ON `source_proposals` (`reviewed_at`) WHERE "source_proposals"."reviewed_at" IS NOT NULL AND "source_proposals"."completed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX `ix_wiki_articles_render_run_id` ON `wiki_articles` (`render_run_id`) WHERE "wiki_articles"."render_run_id" IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `topic_candidates` DROP COLUMN `vault_id`;
--> statement-breakpoint
CREATE TABLE `__new_vaults` (
	`id` text PRIMARY KEY,
	`name` text NOT NULL,
	`owner_id` text NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`deleted_at` text,
	CONSTRAINT `vaults_owner_membership_fkey` FOREIGN KEY (`owner_id`) REFERENCES `vault_memberships`(`user_id`) DEFERRABLE INITIALLY DEFERRED,
	CONSTRAINT "ck_vaults_id_present" CHECK("id" IS NOT NULL),
	CONSTRAINT "ck_vaults_name_type" CHECK(length("name") <= 255)
);
--> statement-breakpoint
INSERT INTO `__new_vaults`(`id`, `name`, `owner_id`, `created_at`, `deleted_at`) SELECT `id`, `name`, `owner_id`, `created_at`, `deleted_at` FROM `vaults`;
--> statement-breakpoint
DROP TABLE `vaults`;
--> statement-breakpoint
ALTER TABLE `__new_vaults` RENAME TO `vaults`;
--> statement-breakpoint
CREATE INDEX `ix_vaults_owner_id` ON `vaults` (`owner_id`);
--> statement-breakpoint
CREATE INDEX `ix_vaults_deleted_at` ON `vaults` (`deleted_at`) WHERE "vaults"."deleted_at" IS NOT NULL;
--> statement-breakpoint
CREATE TRIGGER "vaults_progress_deleted" AFTER UPDATE OF "deleted_at" ON "vaults" WHEN OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL BEGIN SELECT notify_progress('vaults:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER search_index_fts_insert AFTER INSERT ON search_index BEGIN
  INSERT OR IGNORE INTO search_documents (path) VALUES (new.path);
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE path = new.path));
END;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_delete AFTER DELETE ON search_index BEGIN
  DELETE FROM search_fts WHERE rowid = old.rowid;
END;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_update AFTER UPDATE OF body, path ON search_index BEGIN
  DELETE FROM search_fts WHERE rowid = old.rowid;
  INSERT OR IGNORE INTO search_documents (path) VALUES (new.path);
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE path = new.path));
END;
--> statement-breakpoint
CREATE TRIGGER source_documents_tags_insert AFTER INSERT ON source_documents BEGIN
  INSERT OR IGNORE INTO source_tags (tag, source_id) SELECT lower(value), new.id FROM json_each(new.tags) WHERE value <> '';
END;
--> statement-breakpoint
CREATE TRIGGER source_documents_tags_update AFTER UPDATE OF tags ON source_documents BEGIN
  DELETE FROM source_tags WHERE source_id = old.id;
  INSERT OR IGNORE INTO source_tags (tag, source_id) SELECT lower(value), new.id FROM json_each(new.tags) WHERE value <> '';
END;
--> statement-breakpoint
CREATE TRIGGER source_documents_text_insert AFTER INSERT ON source_documents BEGIN
  INSERT INTO source_text (rowid, title, author) VALUES (new.rowid, new.title, new.author);
END;
--> statement-breakpoint
CREATE TRIGGER source_documents_text_delete AFTER DELETE ON source_documents BEGIN
  DELETE FROM source_text WHERE rowid = old.rowid;
END;
--> statement-breakpoint
CREATE TRIGGER source_documents_text_update AFTER UPDATE OF title, author ON source_documents BEGIN
  DELETE FROM source_text WHERE rowid = old.rowid;
  INSERT INTO source_text (rowid, title, author) VALUES (new.rowid, new.title, new.author);
END;
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_changed" AFTER UPDATE OF "status", "current_phase", "phase_status", "stages", "warnings", "outcome", "error", "updated_at", "completed_at" ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_deleted" AFTER DELETE ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || OLD."id"); END
--> statement-breakpoint
CREATE TRIGGER "vault_memberships_progress_removed" AFTER DELETE ON "vault_memberships" BEGIN SELECT notify_progress('vault_memberships:' || (SELECT "id" FROM "vaults") || ':' || OLD."user_id"); END
