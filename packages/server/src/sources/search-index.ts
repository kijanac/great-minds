import { type DrizzleClient, searchIndex, type TransactionClient } from "@great-minds/database";
import { and, eq, like, notInArray, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { SQLiteInsertValue } from "drizzle-orm/sqlite-core";

type Writer = DrizzleClient | TransactionClient;

export const saveIndexedChunks = (
  tx: TransactionClient,
  rows: SQLiteInsertValue<typeof searchIndex>[],
) =>
  tx
    .insert(searchIndex)
    .values(rows)
    .onConflictDoUpdate({
      target: [searchIndex.path, searchIndex.chunkIndex],
      set: {
        heading: sql`excluded.heading`,
        body: sql`excluded.body`,
        contentHash: sql`excluded.content_hash`,
        embedding: sql`excluded.embedding`,
        embeddingModel: sql`excluded.embedding_model`,
        updatedAt: sql`excluded.updated_at`,
      },
    });

export const dropIndexedPath = (tx: TransactionClient, path: string) =>
  tx.delete(searchIndex).where(eq(searchIndex.path, path));

export const moveIndexedPath = (tx: TransactionClient, from: string, to: string) =>
  dropIndexedPath(tx, to).pipe(
    Effect.andThen(tx.update(searchIndex).set({ path: to }).where(eq(searchIndex.path, from))),
  );

export const dropIndexedChunksExcept = (
  tx: TransactionClient,
  path: string,
  keep: ReadonlySet<number>,
) =>
  tx
    .delete(searchIndex)
    .where(
      and(
        eq(searchIndex.path, path),
        keep.size === 0 ? undefined : notInArray(searchIndex.chunkIndex, [...keep]),
      ),
    );

export const dropIndexedPathsExcept = (tx: Writer, prefix: string, keep: readonly string[]) =>
  tx
    .delete(searchIndex)
    .where(
      and(
        like(searchIndex.path, `${prefix}%`),
        keep.length === 0 ? undefined : notInArray(searchIndex.path, [...keep]),
      ),
    );
