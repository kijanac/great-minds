CREATE TABLE `oauth_connections` (
	`grant_id` text PRIMARY KEY,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`client_name` text,
	`computer` text,
	`can_ask` integer NOT NULL,
	`can_change` integer NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	`last_used_at` text,
	CONSTRAINT `oauth_connections_user_id_fkey` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE,
	CONSTRAINT "ck_oauth_connections_grant_id_present" CHECK("grant_id" IS NOT NULL),
	CONSTRAINT "ck_oauth_connections_can_ask_type" CHECK("can_ask" IN (0, 1)),
	CONSTRAINT "ck_oauth_connections_can_change_type" CHECK("can_change" IN (0, 1))
);
--> statement-breakpoint
CREATE INDEX `ix_oauth_connections_user_id` ON `oauth_connections` (`user_id`);--> statement-breakpoint
INSERT INTO `oauth_connections` (`grant_id`, `user_id`, `client_id`, `client_name`, `can_ask`, `can_change`, `created_at`)
SELECT g.`id`, json_extract(g.`payload`, '$.accountId'), json_extract(g.`payload`, '$.clientId'),
  CASE WHEN json_extract(g.`payload`, '$.clientId') = 'gm-cli' THEN 'Great Minds CLI'
    ELSE (SELECT json_extract(c.`payload`, '$.client_name') FROM `oauth_records` c WHERE c.`model` = 'Client' AND c.`id` = json_extract(g.`payload`, '$.clientId')) END,
  (SELECT count(*) FROM json_each(g.`payload`, '$.resources') r WHERE (' ' || r.`value` || ' ') LIKE '% ask %') > 0,
  (SELECT count(*) FROM json_each(g.`payload`, '$.resources') r WHERE (' ' || r.`value` || ' ') LIKE '% change %') > 0,
  strftime('%Y-%m-%dT%H:%M:%fZ', json_extract(g.`payload`, '$.iat'), 'unixepoch')
FROM `oauth_records` g
JOIN `users` u ON u.`id` = json_extract(g.`payload`, '$.accountId')
WHERE g.`model` = 'Grant';
