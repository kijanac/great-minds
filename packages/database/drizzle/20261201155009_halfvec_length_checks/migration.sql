CREATE TABLE `__new_ideas` (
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
INSERT INTO `__new_ideas` (rowid, `idea_id`, `vault_id`, `document_id`, `kind`, `label`, `description`, `embedding`, `embedding_model`, `created_at`) SELECT rowid, `idea_id`, `vault_id`, `document_id`, `kind`, `label`, `description`, `embedding`, `embedding_model`, `created_at` FROM `ideas`;
--> statement-breakpoint
DROP TABLE `ideas`;
--> statement-breakpoint
ALTER TABLE `__new_ideas` RENAME TO `ideas`;
--> statement-breakpoint
CREATE TABLE `__new_search_index` (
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
INSERT INTO `__new_search_index` (rowid, `id`, `vault_id`, `path`, `chunk_index`, `heading`, `body`, `content_hash`, `embedding`, `updated_at`) SELECT rowid, `id`, `vault_id`, `path`, `chunk_index`, `heading`, `body`, `content_hash`, `embedding`, `updated_at` FROM `search_index`;
--> statement-breakpoint
DROP TABLE `search_index`;
--> statement-breakpoint
ALTER TABLE `__new_search_index` RENAME TO `search_index`;
--> statement-breakpoint
CREATE TABLE `__new_topic_proposals` (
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
INSERT INTO `__new_topic_proposals` (rowid, `id`, `vault_id`, `document_id`, `ask_key`, `position`, `title`, `description`, `inclusion_test`, `idea_ids`, `embedding`, `paired`, `created_at`) SELECT rowid, `id`, `vault_id`, `document_id`, `ask_key`, `position`, `title`, `description`, `inclusion_test`, `idea_ids`, `embedding`, `paired`, `created_at` FROM `topic_proposals`;
--> statement-breakpoint
DROP TABLE `topic_proposals`;
--> statement-breakpoint
ALTER TABLE `__new_topic_proposals` RENAME TO `topic_proposals`;
--> statement-breakpoint
CREATE INDEX `ix_ideas_vault_id` ON `ideas` (`vault_id`);
--> statement-breakpoint
CREATE INDEX `ix_ideas_document_id` ON `ideas` (`document_id`);
--> statement-breakpoint
CREATE INDEX `ix_search_index_vault_id` ON `search_index` (`vault_id`);
--> statement-breakpoint
CREATE INDEX `ix_topic_proposals_vault_id` ON `topic_proposals` (`vault_id`);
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
