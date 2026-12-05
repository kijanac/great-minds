import { type DrizzleClient, shares, type TransactionClient } from "@great-minds/database";
import { isUuid, type Uuid } from "@great-minds/domain";
import { and, eq, inArray, sql } from "drizzle-orm";

type Writer = DrizzleClient | TransactionClient;

export const saveShare = (
  client: Writer,
  values: typeof shares.$inferInsert & { readonly includeAnnotations: boolean },
) =>
  client
    .insert(shares)
    .values(values)
    .onConflictDoUpdate({
      target: [shares.createdBy, shares.subjectKind, shares.subjectId],
      targetWhere: sql`${shares.revokedAt} IS NULL`,
      set: { includeAnnotations: values.includeAnnotations },
    })
    .returning();

export const revokeShare = (client: Writer, shareId: Uuid, userId: Uuid, now: Date) =>
  client
    .update(shares)
    .set({ revokedAt: now })
    .where(and(eq(shares.id, shareId), eq(shares.createdBy, userId)))
    .returning({ id: shares.id });

export const discardSessionShares = (client: Writer, sessionIds: readonly string[]) =>
  client
    .delete(shares)
    .where(
      and(eq(shares.subjectKind, "session"), inArray(shares.subjectId, sessionIds.filter(isUuid))),
    );
