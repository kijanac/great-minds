import { sessions, type TransactionClient } from "@great-minds/database";
import { and, eq, inArray, sql } from "drizzle-orm";

import type { HistoryRevision } from "./history/history.ts";

type SessionRow = typeof sessions.$inferSelect;

export const openSession = (tx: TransactionClient, values: typeof sessions.$inferInsert) =>
  tx.insert(sessions).values(values).onConflictDoNothing().returning({ id: sessions.id });

export const recordSessionHistory = (
  tx: TransactionClient,
  session: Pick<SessionRow, "id" | "vaultId">,
  revision: HistoryRevision,
  touchedAt: Date | null,
) =>
  tx
    .update(sessions)
    .set({
      historySeq: revision.last_seq,
      historySha256: revision.sha256,
      updatedAt:
        touchedAt === null
          ? sql`${sessions.updatedAt}`
          : sql`max(${sessions.updatedAt}, ${touchedAt})`,
    })
    .where(and(eq(sessions.id, session.id), eq(sessions.vaultId, session.vaultId)));

export const setSessionTitle = (
  tx: TransactionClient,
  session: Pick<SessionRow, "id" | "vaultId" | "userId">,
  title: string,
  mode: "rename" | "generate",
) =>
  tx
    .update(sessions)
    .set({ title: mode === "rename" ? title : sql`coalesce(${sessions.title}, ${title})` })
    .where(
      and(
        eq(sessions.id, session.id),
        eq(sessions.userId, session.userId),
        eq(sessions.vaultId, session.vaultId),
      ),
    )
    .returning({ title: sessions.title });

export const deleteSessions = (tx: TransactionClient, ids: readonly SessionRow["id"][]) =>
  tx.delete(sessions).where(inArray(sessions.id, [...ids]));
