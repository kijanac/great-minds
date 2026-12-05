import { VaultFiles, pipelineRuns } from "@great-minds/database";
import {
  Forbidden,
  NotFound,
  ServiceUnavailable,
  type JobListQuery,
  type JobPage,
  type JobProgressSnapshot,
  JobProgressSnapshot as JobProgressSnapshotSchema,
  type JobResponse,
  type JobSseEvent,
  type Uuid,
} from "@great-minds/domain";
import { and, count, desc, eq, type SQL } from "drizzle-orm";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import { queueCompile } from "../runs/compile-intent-state.ts";
import { cancelCompileWorkflow } from "./compile-intents.ts";
import { AppConfig, missingModelKey, notConfiguredDetail } from "../platform/config.ts";
import { FileIngestBatches } from "../sources/file-ingest-batches.ts";
import { jobResponse, selectJobs } from "../runs/job-response.ts";
import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import {
  discardRun,
  isActiveRun,
  linkRunToIntent,
  openRun,
  PipelineRunsService,
} from "../runs/pipeline-runs.ts";
import { ProgressChanges } from "../platform/progress-changes.ts";
import { runTrack } from "./run-track.ts";
import { snapshotSse } from "../platform/snapshot-sse.ts";
import { StagedFileIngestWorkflow } from "../sources/staged-file-ingest-workflow.ts";
import { UrlIngestWorkflow } from "../sources/url-ingest-workflow.ts";
import { liveVaultMember, type MemberGrant, type OwnerGrant } from "../vaults/vault-access.ts";

const terminalStatuses = new Set(["completed", "failed", "cancelled"]);

const progressSnapshot = (
  vaultId: Uuid,
  row: typeof pipelineRuns.$inferSelect,
): JobProgressSnapshot => ({
  id: row.id,
  vault_id: vaultId,
  trigger: row.trigger,
  job_status: row.status,
  phase: row.currentPhase,
  stages: row.stages,
  warnings: row.warnings,
  track: runTrack(row),
  outcome: row.outcome,
  ...(row.error ? { error: row.error } : {}),
  created_at: row.createdAt,
  updated_at: row.updatedAt,
  completed_at: row.completedAt,
});

const encodeProgressSnapshot = Schema.encodeSync(Schema.fromJsonString(JobProgressSnapshotSchema));

type JobsServiceShape = {
  readonly requestCompile: (
    grant: OwnerGrant,
    jobId: Uuid,
  ) => Effect.Effect<JobResponse, Forbidden | ServiceUnavailable>;
  readonly cancelCompile: (grant: OwnerGrant, runId: Uuid) => Effect.Effect<void, Forbidden>;
  readonly list: (grant: MemberGrant, query: JobListQuery) => Effect.Effect<JobPage, Forbidden>;
  readonly get: (
    grant: MemberGrant,
    jobId: Uuid,
  ) => Effect.Effect<JobResponse, Forbidden | NotFound>;
  readonly stream: (
    grant: MemberGrant,
    jobId: Uuid,
  ) => Effect.Effect<Stream.Stream<JobSseEvent>, Forbidden | NotFound>;
};

export class JobsService extends Context.Service<JobsService, JobsServiceShape>()(
  "@great-minds/server/JobsService",
) {}

export const JobsServiceLive = Layer.effect(
  JobsService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const config = yield* AppConfig;
    const pipeline = yield* PipelineRunsService;
    const fileIngestBatches = yield* FileIngestBatches;
    const workflowEngine = yield* WorkflowEngine.WorkflowEngine;
    const changes = yield* ProgressChanges;

    const readRun = (userId: Uuid, vaultId: Uuid, jobId: Uuid) =>
      vaultFiles
        .vault(vaultId)
        .query((d) =>
          d
            .select()
            .from(pipelineRuns)
            .where(and(eq(pipelineRuns.id, jobId), liveVaultMember(d, userId)))
            .limit(1),
        )
        .pipe(Effect.map((rows) => rows[0]));

    const requestCompile = (vaultId: Uuid, jobId: Uuid) =>
      vaultFiles.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          const insertedRuns = yield* openRun(tx, {
            id: jobId,
            trigger: "manual",
            status: "pending",
          });
          const insertedRun = insertedRuns.length === 1;

          const intent = yield* queueCompile(tx, jobId);
          const runId = intent.runId ?? jobId;
          yield* linkRunToIntent(tx, runId, intent.id);
          if (insertedRun && runId !== jobId) {
            yield* discardRun(tx, jobId);
          }
          const rows = yield* selectJobs(tx).where(eq(pipelineRuns.id, runId)).limit(1);
          const job = rows[0];
          if (job === undefined) {
            return yield* Effect.die(
              new Error(`compile pipeline run missing for vault ${vaultId}, job ${jobId}`),
            );
          }
          return jobResponse(vaultId, job);
        }),
      );

    return {
      requestCompile: ({ vaultId }, jobId) =>
        Effect.gen(function* () {
          const missing = [
            config.extractModel,
            config.mapModel,
            config.reduceModel,
            config.renderModel,
            config.embeddingModel,
          ]
            .map((model) => missingModelKey(config, model))
            .find((key) => key !== undefined);
          if (missing !== undefined)
            return yield* new ServiceUnavailable({ detail: notConfiguredDetail(missing) });
          return yield* requestCompile(vaultId, jobId);
        }),
      cancelCompile: ({ vaultId }, runId) =>
        Effect.gen(function* () {
          const rows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({
                trigger: pipelineRuns.trigger,
                compileIntentId: pipelineRuns.compileIntentId,
                activeTaskId: pipelineRuns.activeTaskId,
                activeTaskType: pipelineRuns.activeTaskType,
              })
              .from(pipelineRuns)
              .where(and(eq(pipelineRuns.id, runId), isActiveRun))
              .limit(1),
          );
          const run = rows[0];
          if (run === undefined) return;
          if (run.compileIntentId !== null) {
            yield* cancelCompileWorkflow(vaultId, run.compileIntentId).pipe(
              Effect.provideService(WorkflowEngine.WorkflowEngine, workflowEngine),
              Effect.provideService(PipelineRunsService, pipeline),
            );
            return;
          }
          yield* pipeline.cancel(vaultId, runId);
          if (run.activeTaskType === "staged_file_ingest" && run.activeTaskId !== null) {
            yield* workflowEngine.interruptUnsafe(
              StagedFileIngestWorkflow,
              yield* StagedFileIngestWorkflow.executionId({
                vaultId,
                batchId: run.activeTaskId,
                pipelineRunId: run.activeTaskId,
                files: [],
              }),
            );
          }
          if (run.activeTaskType === "url_ingest" && run.activeTaskId !== null) {
            yield* workflowEngine.interruptUnsafe(
              UrlIngestWorkflow,
              yield* UrlIngestWorkflow.executionId({ vaultId, pipelineRunId: run.activeTaskId }),
            );
          }
          if (run.trigger === "staged_files") {
            yield* fileIngestBatches.cancel(vaultId, runId);
          }
        }),
      list: ({ vaultId }, query) =>
        Effect.gen(function* () {
          const conditions: SQL[] = [];
          if (query.status === "active") {
            conditions.push(isActiveRun);
          } else if (query.status !== undefined) {
            conditions.push(eq(pipelineRuns.status, query.status));
          }
          const where = and(...conditions);
          const totals = yield* vaultFiles
            .vault(vaultId)
            .query((d) => d.select({ total: count() }).from(pipelineRuns).where(where));
          const rows = yield* vaultFiles
            .vault(vaultId)
            .query((d) =>
              selectJobs(d)
                .where(where)
                .orderBy(desc(pipelineRuns.createdAt))
                .limit(query.limit)
                .offset(query.offset),
            );
          return pageEnvelope(
            rows.map((row) => jobResponse(vaultId, row)),
            query,
            yield* oneTotal(totals),
          );
        }),
      get: ({ vaultId }, jobId) =>
        Effect.gen(function* () {
          const rows = yield* vaultFiles
            .vault(vaultId)
            .query((d) => selectJobs(d).where(eq(pipelineRuns.id, jobId)).limit(1));
          const job = rows[0];
          if (job === undefined) return yield* new NotFound({ detail: "Job not found" });
          return jobResponse(vaultId, job);
        }),
      stream: ({ userId, vaultId }, jobId) =>
        Effect.gen(function* () {
          const read = readRun(userId, vaultId, jobId);
          if ((yield* read) === undefined) return yield* new NotFound({ detail: "Job not found" });
          return snapshotSse(
            jobId,
            changes.subscribe("pipeline_runs", { userId, vaultId }, jobId),
            read,
            (row) => {
              const snapshot = progressSnapshot(vaultId, row);
              const data = encodeProgressSnapshot(snapshot);
              return {
                version: data,
                data: () => data,
                terminal: terminalStatuses.has(snapshot.job_status),
              };
            },
          );
        }),
    } satisfies JobsServiceShape;
  }),
);
