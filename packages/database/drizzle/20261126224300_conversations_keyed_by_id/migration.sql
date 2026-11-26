ALTER TABLE "replies" DROP CONSTRAINT "replies_session_id_vault_id_fkey";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "uq_sessions_vault_idempotency";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_pkey";--> statement-breakpoint
ALTER TABLE "sessions" ADD PRIMARY KEY ("id");--> statement-breakpoint
DROP INDEX "uq_replies_live_session";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_replies_live_session" ON "replies" ("session_id") WHERE "status" IN ('admitting', 'running', 'settling');--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "uq_sessions_user_idempotency" UNIQUE("user_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "replies" ADD CONSTRAINT "replies_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE CASCADE;