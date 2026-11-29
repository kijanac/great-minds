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
INSERT OR IGNORE INTO search_documents (vault_id, path) SELECT DISTINCT vault_id, path FROM search_index;
--> statement-breakpoint
INSERT INTO search_fts (rowid, body, doc) SELECT s.rowid, s.body, 'd' || d.id FROM search_index s JOIN search_documents d ON d.vault_id = s.vault_id AND d.path = s.path;
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_changed" AFTER UPDATE OF "status", "current_phase", "phase_status", "stages", "warnings", "outcome", "error", "updated_at", "completed_at" ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "pipeline_runs_progress_deleted" AFTER DELETE ON "pipeline_runs" BEGIN SELECT notify_progress('pipeline_runs:' || OLD."id"); END
--> statement-breakpoint
CREATE TRIGGER "replies_progress_changed" AFTER UPDATE OF "version" ON "replies" BEGIN SELECT notify_progress('replies:' || NEW."id"); END
--> statement-breakpoint
CREATE TRIGGER "replies_progress_deleted" AFTER DELETE ON "replies" BEGIN SELECT notify_progress('replies:' || OLD."id"); END
--> statement-breakpoint
CREATE TRIGGER "vault_memberships_progress_removed" AFTER DELETE ON "vault_memberships" BEGIN SELECT notify_progress('vault_memberships:' || OLD."vault_id" || ':' || OLD."user_id"); END
--> statement-breakpoint
CREATE TRIGGER "vaults_progress_deleted" AFTER UPDATE OF "deleted_at" ON "vaults" WHEN OLD."deleted_at" IS NULL AND NEW."deleted_at" IS NOT NULL BEGIN SELECT notify_progress('vaults:' || NEW."id"); END
