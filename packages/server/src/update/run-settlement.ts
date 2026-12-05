import {
  compileIntents,
  type VaultDatabase,
  VaultFiles,
  fileIngestBatches,
  pipelineRuns,
  urlIngestRequests,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { Effect } from "effect";

import { CompileWorkflow } from "./compile-intents.ts";
import {
  reconcileVaults,
  reconcilerLoop,
  settleLost,
  workflowHandle,
  type WorkflowStatus,
} from "../platform/durable-operation.ts";
import { StructuredLogger } from "../platform/logging.ts";
import { isActiveRun, PipelineRunsService } from "../runs/pipeline-runs.ts";
import { StagedFileIngestWorkflow } from "../sources/staged-file-ingest-workflow.ts";
import { UrlIngestWorkflow } from "../sources/url-ingest-workflow.ts";

const SETTLEMENT_INTERVAL = "30 seconds";
const ACTIVE_RUN_PAGE = 500;

export const LOST_RUN_ERROR =
  "This run was lost: the record of its work is missing, so it cannot continue. Start it again.";

type ActiveRun = {
  readonly id: Uuid;
  readonly activeTaskId: Uuid | null;
  readonly activeTaskType: string | null;
  readonly compileIntentId: Uuid | null;
};

const NO_TASK: WorkflowStatus = { _tag: "Missing" };

export const settleRuns = Effect.gen(function* () {
  const vaultFiles = yield* VaultFiles;
  const pipeline = yield* PipelineRunsService;
  const logger = yield* StructuredLogger;
  const workflows = {
    compile: yield* workflowHandle(CompileWorkflow),
    stagedFileIngest: yield* workflowHandle(StagedFileIngestWorkflow),
    urlIngest: yield* workflowHandle(UrlIngestWorkflow),
  };

  const taskStatus = (vaultId: Uuid, run: ActiveRun): Effect.Effect<WorkflowStatus> => {
    const task = run.activeTaskId;
    if (task === null) return Effect.succeed(NO_TASK);
    if (run.activeTaskType === "compile")
      return workflows.compile.status({ intentId: task, vaultId, pipelineRunId: run.id });
    if (run.activeTaskType === "staged_file_ingest")
      return workflows.stagedFileIngest.status({
        vaultId,
        batchId: task,
        pipelineRunId: task,
        files: [],
      });
    if (run.activeTaskType === "url_ingest")
      return workflows.urlIngest.status({ vaultId, pipelineRunId: task });
    return Effect.succeed(NO_TASK);
  };

  const exists = (rows: readonly unknown[]) => rows.length > 0;
  const continueWork = (db: VaultDatabase, run: ActiveRun) =>
    Effect.gen(function* () {
      const task = run.activeTaskId;
      if (run.activeTaskType === "compile" && task !== null) {
        const [intent] = yield* db.query((d) =>
          d
            .select({
              pipelineRunId: compileIntents.pipelineRunId,
              dispatchedAt: compileIntents.dispatchedAt,
            })
            .from(compileIntents)
            .where(and(eq(compileIntents.id, task), isNull(compileIntents.satisfiedAt)))
            .limit(1),
        );
        if (intent !== undefined && intent.dispatchedAt !== null) {
          yield* workflows.compile.start({
            intentId: task,
            vaultId: db.vaultId,
            pipelineRunId: intent.pipelineRunId ?? run.id,
          });
          return true;
        }
        if (intent !== undefined) return true;
      }
      if (run.activeTaskType === "url_ingest" && task !== null) {
        const [request] = yield* db.query((d) =>
          d
            .select({ dispatchedAt: urlIngestRequests.dispatchedAt })
            .from(urlIngestRequests)
            .where(eq(urlIngestRequests.id, task))
            .limit(1),
        );
        if (request !== undefined && request.dispatchedAt !== null) {
          yield* workflows.urlIngest.start({ vaultId: db.vaultId, pipelineRunId: task });
          return true;
        }
        if (request !== undefined) return true;
      }
      const intents = yield* db.query((d) =>
        d
          .select({ id: compileIntents.id })
          .from(compileIntents)
          .where(
            and(
              isNull(compileIntents.satisfiedAt),
              or(
                eq(compileIntents.pipelineRunId, run.id),
                run.compileIntentId === null
                  ? sql`false`
                  : eq(compileIntents.id, run.compileIntentId),
              ),
            ),
          )
          .limit(1),
      );
      if (exists(intents)) return true;
      const batches = yield* db.query((d) =>
        d
          .select({ id: fileIngestBatches.id })
          .from(fileIngestBatches)
          .where(
            and(
              eq(fileIngestBatches.id, run.id),
              inArray(fileIngestBatches.status, ["uploading", "processing"]),
            ),
          )
          .limit(1),
      );
      return exists(batches);
    });
  const fail = (vaultId: Uuid, run: ActiveRun, event: string, error: string) =>
    Effect.gen(function* () {
      yield* logger.warn(event, {
        pipeline_run_id: run.id,
        vault_id: vaultId,
        active_task_type: run.activeTaskType ?? "",
        error_message: error,
      });
      yield* pipeline.fail(vaultId, run.id, error);
      return true;
    });

  const settled: Uuid[] = [];
  yield* reconcileVaults(vaultFiles, {
    pending: (db) =>
      db.query((d) =>
        d
          .select({
            id: pipelineRuns.id,
            activeTaskId: pipelineRuns.activeTaskId,
            activeTaskType: pipelineRuns.activeTaskType,
            compileIntentId: pipelineRuns.compileIntentId,
          })
          .from(pipelineRuns)
          .where(isActiveRun)
          .limit(ACTIVE_RUN_PAGE),
      ),
    handle: (db, run) =>
      settleLost({
        status: taskStatus(db.vaultId, run),
        onMissing: Effect.flatMap(continueWork(db, run), (continuing) =>
          continuing
            ? Effect.succeed(false)
            : fail(db.vaultId, run, "pipeline_run.lost", LOST_RUN_ERROR),
        ),
        onSuspended: Effect.succeed(false),
        onEnded: (failure) =>
          failure === undefined
            ? Effect.succeed(false)
            : fail(db.vaultId, run, "pipeline_run.settled_from_workflow", failure),
      }).pipe(Effect.tap((done) => Effect.sync(() => done && settled.push(run.id)))),
    concurrency: 1,
  });
  return settled;
});

export const RunSettlementLoopLive = reconcilerLoop({
  failureEvent: "run_settlement_tick_failed",
  interval: SETTLEMENT_INTERVAL,
  tick: settleRuns,
});
