import {
  type DrizzleClient,
  fileIngestBatches,
  fileIngestFiles,
  type TransactionClient,
} from "@great-minds/database";
import type { FileFingerprint, Uuid } from "@great-minds/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Effect } from "effect";

type Writer = DrizzleClient | TransactionClient;
type OpenBatchStatus = "uploading" | "processing";
type OpenFileStatus = "pending" | "uploaded" | "processing";
type EndedStatus = "failed" | "cancelled";

export const openBatch = (
  tx: TransactionClient,
  batch: { readonly id: Uuid; readonly createdBy: Uuid; readonly expiresAt: Date },
  files: ReadonlyArray<Omit<typeof fileIngestFiles.$inferInsert, "batchId" | "status">>,
) =>
  Effect.andThen(
    tx.insert(fileIngestBatches).values({ ...batch, status: "uploading" }),
    tx
      .insert(fileIngestFiles)
      .values(files.map((file) => ({ ...file, batchId: batch.id, status: "pending" as const }))),
  );

export const discardBatchesBy = (tx: TransactionClient, userId: Uuid) =>
  tx.delete(fileIngestBatches).where(eq(fileIngestBatches.createdBy, userId));

export const markFilesUploaded = (db: Writer, batchId: Uuid, hashes: readonly FileFingerprint[]) =>
  db
    .update(fileIngestFiles)
    .set({ status: "uploaded", uploadedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(fileIngestFiles.batchId, batchId),
        inArray(fileIngestFiles.hash, hashes),
        eq(fileIngestFiles.status, "pending"),
      ),
    );

export const commitBatch = (tx: TransactionClient, batchId: Uuid) =>
  Effect.gen(function* () {
    const committed = yield* tx
      .update(fileIngestBatches)
      .set({ status: "processing", committedAt: sql`now()`, updatedAt: sql`now()` })
      .where(and(eq(fileIngestBatches.id, batchId), eq(fileIngestBatches.status, "uploading")))
      .returning({ id: fileIngestBatches.id });
    if (committed.length === 0) return false;
    yield* tx
      .update(fileIngestFiles)
      .set({ status: "processing", updatedAt: sql`now()` })
      .where(and(eq(fileIngestFiles.batchId, batchId), eq(fileIngestFiles.status, "uploaded")));
    return true;
  });

export const completeBatch = (db: Writer, batchId: Uuid) =>
  db
    .update(fileIngestBatches)
    .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(fileIngestBatches.id, batchId), eq(fileIngestBatches.status, "processing")))
    .returning({ id: fileIngestBatches.id });

export const endBatch = (
  db: Writer,
  batchId: Uuid,
  from: OpenBatchStatus,
  status: EndedStatus,
  error: string,
) =>
  db
    .update(fileIngestBatches)
    .set({ status, error, completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(fileIngestBatches.id, batchId), eq(fileIngestBatches.status, from)))
    .returning({ id: fileIngestBatches.id });

export const completeFiles = (db: Writer, batchId: Uuid, hashes: readonly FileFingerprint[]) =>
  db
    .update(fileIngestFiles)
    .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(fileIngestFiles.batchId, batchId),
        inArray(fileIngestFiles.hash, hashes),
        eq(fileIngestFiles.status, "processing"),
      ),
    );

export const endFiles = (
  db: Writer,
  batchId: Uuid,
  from: readonly OpenFileStatus[],
  status: EndedStatus,
  error: string,
  hash?: FileFingerprint,
) =>
  db
    .update(fileIngestFiles)
    .set({ status, error, completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(
      and(
        eq(fileIngestFiles.batchId, batchId),
        hash === undefined ? undefined : eq(fileIngestFiles.hash, hash),
        inArray(fileIngestFiles.status, from),
      ),
    );
