import {
  VaultFiles,
  fileIngestBatches,
  fileIngestFiles,
  sourceDocuments,
} from "@great-minds/database";
import { Conflict, FileFingerprint, Uuid } from "@great-minds/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Cause, Effect, Exit, Option, Schema } from "effect";
import * as Activity from "effect/workflow/Activity";
import * as Workflow from "effect/workflow/Workflow";

import { queueCompile, linkRunToIntent } from "./compile-intents.ts";
import { stagedFileToMarkdown } from "./conversion.ts";
import { fileContentHash, rawFileHash } from "./crypto.ts";
import { causeDetails, formatError } from "./error-details.ts";
import { buildDocument } from "./markdown.ts";
import { StructuredLogger } from "./logging.ts";
import {
  endedByRunNotActive,
  PipelineRunsService,
  progressSteps,
  RunNotActive,
} from "./pipeline-runs.ts";
import { identifySourceMarkdown } from "./source-identity.ts";
import { SourceDocumentsService } from "./source-documents.ts";
import { StagedStorage } from "./storage.ts";

export const STAGED_FILE_INGEST_STEP_LABELS = {
  prepare_sources: "Uploading files",
  read_files: "Preparing documents",
  index_documents: "Adding to the library",
} as const;

const StagedFile = Schema.Struct({
  name: Schema.String,
  size: Schema.Number,
  hash: FileFingerprint,
  mimetype: Schema.String,
  needsCompile: Schema.Boolean,
});

export const StagedFileIngestWorkflow = Workflow.make("StagedFileIngest", {
  payload: {
    vaultId: Uuid,
    batchId: Uuid,
    pipelineRunId: Uuid,
    files: Schema.Array(StagedFile),
  },
  idempotencyKey: ({ pipelineRunId }) => pipelineRunId,
  success: Schema.Struct({
    ingested: Schema.Number,
    skipped: Schema.Number,
    failed: Schema.Number,
  }),
  error: RunNotActive,
});

const StagedFileFailure = Schema.Struct({
  name: Schema.String,
  hash: FileFingerprint,
  error: Schema.String,
});

export const StagedFileIngestPersistResult = Schema.Struct({
  ingested: Schema.Number,
  skipped: Schema.Number,
  failures: Schema.Array(StagedFileFailure),
  cleanupHashes: Schema.Array(FileFingerprint),
});

export const StagedFileIngestWorkflowLive = StagedFileIngestWorkflow.toLayer((payload) => {
  const persist = Activity.make({
    name: "staged-file-ingest-persist",
    success: StagedFileIngestPersistResult,
    error: RunNotActive,
    execute: Effect.gen(function* () {
      const vaultFiles = yield* VaultFiles;
      const stagedStorage = yield* StagedStorage;
      const sourceDocumentsService = yield* SourceDocumentsService;
      const pipeline = yield* PipelineRunsService;
      const logger = yield* StructuredLogger;
      const vaultId = payload.vaultId;
      const batchId = payload.batchId;
      const runId = payload.pipelineRunId;
      const total = payload.files.length;

      const existingRows = yield* vaultFiles
        .vault(vaultId)
        .query((d) =>
          d
            .select({ path: sourceDocuments.filePath, hash: sourceDocuments.fileHash })
            .from(sourceDocuments)
            .where(eq(sourceDocuments.vaultId, vaultId)),
        );
      const existingHashes = new Map(existingRows.map((row) => [row.path, row.hash]));
      const admittedFiles = yield* vaultFiles.vault(vaultId).query((d) =>
        d
          .select({
            hash: fileIngestFiles.hash,
            incarnationId: fileIngestFiles.sourceIncarnationId,
          })
          .from(fileIngestFiles)
          .where(eq(fileIngestFiles.batchId, batchId)),
      );
      const admissions = new Map(admittedFiles.map((file) => [file.hash, file.incarnationId]));

      yield* pipeline.updateProgress(
        vaultId,
        runId,
        "source_ingest",
        "started",
        progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "prepare_sources", {
          counts: { read_files: [0, total] },
        }),
      );
      yield* pipeline.updateProgress(
        vaultId,
        runId,
        "source_ingest",
        "progress",
        progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "read_files", {
          completed: new Set(["prepare_sources"]),
          counts: { read_files: [0, total] },
        }),
      );

      const converted = yield* Effect.forEach(
        payload.files,
        (file) =>
          Effect.exit(
            Effect.gen(function* () {
              const incarnationId = admissions.get(file.hash);
              if (incarnationId === undefined || incarnationId === null) {
                return yield* new Conflict({
                  detail: "This file import has no source admission. Start a new upload batch.",
                });
              }
              const source = yield* sourceDocumentsService.admission(vaultId, incarnationId);
              const bytes = yield* stagedStorage.readStagedBytes(vaultId, batchId, file.hash);
              if (bytes.byteLength !== file.size || rawFileHash(bytes) !== file.hash) {
                return yield* Effect.die(
                  new Error(`Staged file integrity check failed: ${file.name}`),
                );
              }
              const markdown = yield* Effect.tryPromise({
                try: () => stagedFileToMarkdown(bytes, file.name, file.mimetype),
                catch: (error) => error,
              });
              const content = identifySourceMarkdown(
                buildDocument(markdown, { sourceType: "document" }),
                source.id,
                null,
                source.incarnationId,
              );
              return { file, source, content };
            }),
          ),
        { concurrency: 4 },
      );

      let ingested = 0;
      let skipped = 0;
      const failures: { name: string; hash: FileFingerprint; error: string }[] = [];
      const seen = new Set<string>();
      const cleanup = payload.files.map((file) => file.hash);

      for (const [index, result] of converted.entries()) {
        if (Exit.isFailure(result)) {
          if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.interrupt;
          const file = payload.files[index];
          if (file === undefined) {
            return yield* Effect.die(
              new Error(`Converted staged file ${index} has no input entry`),
            );
          }
          const error = causeDetails(result.cause);
          const failure = Option.getOrUndefined(Cause.findErrorOption(result.cause));
          failures.push({
            name: file.name,
            hash: file.hash,
            error:
              failure instanceof Conflict
                ? failure.detail
                : "The file could not be read or converted",
          });
          yield* logger.warn("staged_file_ingest.fetch_failed", {
            vault_id: vaultId,
            pipeline_run_id: runId,
            file_name: file.name,
            error: error.errorType,
            error_message: error.message,
          });
          continue;
        }
        const { content, file, source } = result.value;
        yield* pipeline.requireActive(vaultId, runId);
        const written = yield* Effect.result(
          sourceDocumentsService.write(source, content, file.hash),
        );
        if (written._tag === "Failure") {
          failures.push({ name: file.name, hash: file.hash, error: written.failure.detail });
          continue;
        }
        if (
          (existingHashes.get(source.filePath) === fileContentHash(content) ||
            seen.has(source.id)) &&
          !file.needsCompile
        )
          skipped += 1;
        else ingested += 1;
        seen.add(source.id);
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "source_ingest",
          "progress",
          progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "index_documents", {
            completed: new Set(["prepare_sources", "read_files"]),
            counts: {
              index_documents: [ingested + skipped + failures.length, total],
            },
          }),
        );
      }

      yield* pipeline.updateProgress(
        vaultId,
        runId,
        "source_ingest",
        "progress",
        progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "index_documents", {
          completed: new Set(["prepare_sources", "read_files"]),
          counts: {
            index_documents: [ingested + skipped + failures.length, total],
          },
        }),
      );

      const failedHashes = new Set(failures.map((failure) => failure.hash));
      const completedHashes = payload.files
        .filter((file) => !failedHashes.has(file.hash))
        .map((file) => file.hash);
      if (completedHashes.length > 0) {
        yield* vaultFiles.vault(vaultId).write((d) =>
          d
            .update(fileIngestFiles)
            .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
            .where(
              and(
                eq(fileIngestFiles.batchId, batchId),
                inArray(fileIngestFiles.hash, completedHashes),
                eq(fileIngestFiles.status, "processing"),
              ),
            ),
        );
      }
      yield* Effect.forEach(
        failures,
        (failure) =>
          vaultFiles.vault(vaultId).write((d) =>
            d
              .update(fileIngestFiles)
              .set({
                status: "failed",
                error: failure.error,
                completedAt: sql`now()`,
                updatedAt: sql`now()`,
              })
              .where(
                and(
                  eq(fileIngestFiles.batchId, batchId),
                  eq(fileIngestFiles.hash, failure.hash),
                  eq(fileIngestFiles.status, "processing"),
                ),
              ),
          ),
        { concurrency: 4 },
      );

      return { ingested, skipped, failures, cleanupHashes: cleanup };
    }),
  });

  const finalize = (result: typeof StagedFileIngestPersistResult.Type) =>
    Activity.make({
      name: "staged-file-ingest-finalize",
      success: StagedFileIngestWorkflow.successSchema,
      execute: Effect.gen(function* () {
        const vaultFiles = yield* VaultFiles;
        const stagedStorage = yield* StagedStorage;
        const pipeline = yield* PipelineRunsService;
        const logger = yield* StructuredLogger;
        const vaultId = payload.vaultId;
        const batchId = payload.batchId;
        const runId = payload.pipelineRunId;
        const total = payload.files.length;

        const { ingested, skipped, failures, cleanupHashes } = result;
        const failed = failures.length;

        const cleanupResults = yield* Effect.forEach(
          cleanupHashes,
          (hash) => Effect.exit(stagedStorage.deleteStaged(vaultId, batchId, hash)),
          { concurrency: 4 },
        );
        const cleanupFailures = cleanupResults.filter(Exit.isFailure).length;
        if (cleanupFailures > 0) {
          yield* logger.warn("staged_file_ingest.cleanup_failures", {
            vault_id: vaultId,
            pipeline_run_id: runId,
            failed: cleanupFailures,
            total: cleanupHashes.length,
          });
        }

        const nothingAdded = failed > 0 && ingested + skipped === 0;
        if (failed > 0 && !nothingAdded)
          yield* pipeline.recordWarning(vaultId, runId, {
            phase: "read_files",
            message: `of ${total} files could not be added`,
            count: failed,
            items: failures.map((failure) => `${failure.name}: ${failure.error}`).toSorted(),
          });
        if (nothingAdded) {
          const error = `${failed} of ${total} files could not be ingested`;
          const detail = failures.map((failure) => `${failure.name}: ${failure.error}`).join("; ");
          yield* pipeline.updateProgress(
            payload.vaultId,
            runId,
            "source_ingest",
            "failed",
            progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "read_files", {
              completed: new Set(["prepare_sources"]),
              failed: new Set(["read_files"]),
              counts: {
                read_files: [total, total],
                index_documents: [ingested + skipped, total],
              },
              details: { read_files: detail },
            }),
            error,
          );
        } else {
          if (ingested > 0)
            yield* vaultFiles.vault(vaultId).transaction((tx) =>
              Effect.gen(function* () {
                const intent = yield* queueCompile(tx, vaultId, runId);
                yield* linkRunToIntent(tx, runId, intent.id);
              }),
            );
          yield* pipeline.updateProgress(
            vaultId,
            runId,
            "source_ingest",
            "completed",
            progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "index_documents", {
              completed: new Set(Object.keys(STAGED_FILE_INGEST_STEP_LABELS)),
              counts: {
                read_files: [total, total],
                index_documents: [ingested + skipped, total],
              },
            }),
          );
          if (ingested === 0) yield* pipeline.complete(vaultId, runId);
        }
        yield* vaultFiles.vault(vaultId).write((d) =>
          d
            .update(fileIngestBatches)
            .set({
              status: nothingAdded ? "failed" : "completed",
              error: nothingAdded ? `${failed} of ${total} files could not be ingested` : null,
              completedAt: sql`now()`,
              updatedAt: sql`now()`,
            })
            .where(
              and(eq(fileIngestBatches.id, batchId), eq(fileIngestBatches.status, "processing")),
            ),
        );
        return { ingested, skipped, failed };
      }),
    });

  const failRun = <E>(step: "persist" | "finalize", cause: Cause.Cause<E>) =>
    Effect.gen(function* () {
      const vaultFiles = yield* VaultFiles;
      const pipeline = yield* PipelineRunsService;
      const logger = yield* StructuredLogger;
      const error = causeDetails(cause);
      const formatted = formatError(error);
      yield* logger.error("staged_file_ingest.failed", {
        vault_id: payload.vaultId,
        pipeline_run_id: payload.pipelineRunId,
        step,
        error_type: error.errorType,
        error_message: error.message,
      });
      yield* pipeline.updateProgress(
        payload.vaultId,
        payload.pipelineRunId,
        "source_ingest",
        "failed",
        progressSteps(STAGED_FILE_INGEST_STEP_LABELS, "prepare_sources", {
          failed: new Set(["prepare_sources"]),
          details: { prepare_sources: formatted },
        }),
        formatted,
      );
      yield* vaultFiles.vault(payload.vaultId).write((d) =>
        d
          .update(fileIngestBatches)
          .set({
            status: "failed",
            error: formatted,
            completedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(fileIngestBatches.id, payload.batchId),
              eq(fileIngestBatches.status, "processing"),
            ),
          ),
      );
      yield* vaultFiles.vault(payload.vaultId).write((d) =>
        d
          .update(fileIngestFiles)
          .set({
            status: "failed",
            error: formatted,
            completedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(fileIngestFiles.batchId, payload.batchId),
              eq(fileIngestFiles.status, "processing"),
            ),
          ),
      );
      return yield* Effect.failCause(cause);
    });

  const recoverTerminal = <E>(step: "persist" | "finalize", cause: Cause.Cause<E>) => {
    if (Cause.hasInterruptsOnly(cause) || endedByRunNotActive(cause))
      return Effect.failCause(cause);
    return failRun(step, cause);
  };

  return Effect.gen(function* () {
    const persisted = yield* Activity.retry(Effect.sandbox(persist), {
      times: 1,
      while: (cause) => !endedByRunNotActive(cause),
    }).pipe(
      Effect.catch((cause) => Effect.failCause(cause)),
      Effect.catchCause((cause) => recoverTerminal("persist", cause)),
    );
    return yield* Activity.retry(Effect.sandbox(finalize(persisted)), { times: 1 }).pipe(
      Effect.catch((cause) => Effect.failCause(cause)),
      Effect.catchCause((cause) => recoverTerminal("finalize", cause)),
    );
  });
});
