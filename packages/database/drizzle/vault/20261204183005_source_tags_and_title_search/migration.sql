CREATE TABLE source_tags (tag TEXT NOT NULL, source_id TEXT NOT NULL REFERENCES source_documents (id) ON DELETE CASCADE, PRIMARY KEY (tag, source_id)) WITHOUT ROWID;
--> statement-breakpoint
CREATE INDEX ix_source_tags_source_id ON source_tags (source_id);
--> statement-breakpoint
INSERT OR IGNORE INTO source_tags (tag, source_id) SELECT lower(tag_value.value), source_documents.id FROM source_documents, json_each(source_documents.tags) AS tag_value WHERE tag_value.value <> '';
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
CREATE VIRTUAL TABLE source_text USING fts5(title, author, content='', contentless_delete=1, tokenize='trigram');
--> statement-breakpoint
INSERT INTO source_text (rowid, title, author) SELECT rowid, title, author FROM source_documents;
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
