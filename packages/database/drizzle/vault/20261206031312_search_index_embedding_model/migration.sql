ALTER TABLE `search_index` ADD `embedding_model` text;--> statement-breakpoint
UPDATE `search_index` SET `embedding_model` = 'qwen/qwen3-embedding-8b' WHERE `embedding` IS NOT NULL;