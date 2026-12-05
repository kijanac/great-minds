import { type DrizzleClient, replies, type TransactionClient } from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

type Writer = DrizzleClient | TransactionClient;
type ReplyInsert = typeof replies.$inferInsert;

export const runningUnstoppedReply = (replyId: Uuid) =>
  and(eq(replies.id, replyId), eq(replies.status, "running"), eq(replies.stopRequested, false));

export const openReply = (
  tx: TransactionClient,
  reply: Pick<ReplyInsert, "id" | "vaultId" | "userId" | "sessionId" | "request">,
  now: Date,
) =>
  tx
    .insert(replies)
    .values({ ...reply, status: "admitting", createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: replies.id })
    .returning();

export const admitReply = (tx: TransactionClient, replyId: Uuid, now: Date) =>
  tx
    .update(replies)
    .set({ status: "running", version: sql`${replies.version} + 1`, updatedAt: now })
    .where(eq(replies.id, replyId));

export const markReplyDispatched = (db: Writer, replyId: Uuid) =>
  db
    .update(replies)
    .set({ dispatchedAt: sql`coalesce(${replies.dispatchedAt}, now())`, updatedAt: sql`now()` })
    .where(
      and(eq(replies.id, replyId), eq(replies.status, "running"), isNull(replies.dispatchedAt)),
    );

export const saveReplyProgress = (
  db: Writer,
  replyId: Uuid,
  progress: Pick<Required<ReplyInsert>, "answer" | "sources">,
) =>
  db
    .update(replies)
    .set({ ...progress, version: sql`${replies.version} + 1`, updatedAt: sql`now()` })
    .where(and(eq(replies.id, replyId), eq(replies.status, "running")));

export const claimGenerationStep = (db: Writer, replyId: Uuid, cursor: number) =>
  db
    .update(replies)
    .set({ activeGenerationStep: cursor, updatedAt: sql`now()` })
    .where(
      and(
        runningUnstoppedReply(replyId),
        eq(replies.generationCursor, cursor),
        isNull(replies.activeGenerationStep),
      ),
    )
    .returning({ id: replies.id });

export const advanceGenerationCursor = (db: Writer, replyId: Uuid, cursor: number) =>
  db
    .update(replies)
    .set({ generationCursor: cursor, activeGenerationStep: null, updatedAt: sql`now()` })
    .where(and(eq(replies.id, replyId), eq(replies.status, "running")));

const stoppable = inArray(replies.status, ["admitting", "running"]);

export const requestReplyStop = (db: Writer, replyId: Uuid) =>
  db
    .update(replies)
    .set({ stopRequested: true, updatedAt: sql`now()` })
    .where(and(eq(replies.id, replyId), stoppable));

export const requestVaultRepliesStop = (db: Writer, vaultIds: readonly Uuid[]) =>
  db
    .update(replies)
    .set({ stopRequested: true, updatedAt: sql`now()` })
    .where(and(inArray(replies.vaultId, [...vaultIds]), stoppable))
    .returning({ id: replies.id });

export const freezeSettlement = (
  tx: TransactionClient,
  replyId: Uuid,
  settlement: ReplyInsert["settlement"],
  now: Date,
) =>
  tx
    .update(replies)
    .set({
      status: "settling",
      settlement,
      version: sql`${replies.version} + 1`,
      updatedAt: now,
    })
    .where(eq(replies.id, replyId));

export const settleReply = (
  tx: TransactionClient,
  replyId: Uuid,
  outcome: Pick<Required<ReplyInsert>, "answer" | "sources"> &
    (
      | { readonly status: "completed" | "stopped" }
      | { readonly status: "failed"; readonly message: string }
    ),
  now: Date,
) =>
  tx
    .update(replies)
    .set({
      status: outcome.status,
      answer: outcome.answer,
      sources: outcome.sources,
      error: outcome.status === "failed" ? outcome.message : null,
      settlement: null,
      activeGenerationStep: null,
      version: sql`${replies.version} + 1`,
      updatedAt: now,
    })
    .where(eq(replies.id, replyId));
