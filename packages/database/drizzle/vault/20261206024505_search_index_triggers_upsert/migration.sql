DROP TRIGGER search_index_fts_insert;
--> statement-breakpoint
DROP TRIGGER search_index_fts_update;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_insert AFTER INSERT ON search_index BEGIN
  INSERT INTO search_documents (path) VALUES (new.path) ON CONFLICT (path) DO NOTHING;
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE path = new.path));
END;
--> statement-breakpoint
CREATE TRIGGER search_index_fts_update AFTER UPDATE OF body, path ON search_index BEGIN
  DELETE FROM search_fts WHERE rowid = old.rowid;
  INSERT INTO search_documents (path) VALUES (new.path) ON CONFLICT (path) DO NOTHING;
  INSERT INTO search_fts (rowid, body, doc) VALUES (new.rowid, new.body, (SELECT 'd' || id FROM search_documents WHERE path = new.path));
END;
