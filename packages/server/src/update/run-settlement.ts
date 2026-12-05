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
import { causeDetails, failedCause, formatError } from "@great-minds/domain";
import { Effect, Layer, Option } from "effect";
import type * as Workflow from "effect/workflow/Workflow";

import { backgroundLoop } from "../platform/background-loop.ts";
import { workflowHandle } from "../platform/durable-operation.ts";
import { CompileWorkflow } from "./compile-intents.ts";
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

const runWorkflows = Effect.gen(function* () {
  return {
    compile: yield* workflowHandle(CompileWorkflow),
    stagedFileIngest: yield* workflowHandle(StagedFileIngestWorkflow),
    urlIngest: yield* workflowHandle(UrlIngestWorkflow),
  };
});

const pollTask = (
  workflows: Effect.Success<typeof runWorkflows>,
  vaultId: Uuid,
  run: ActiveRun & { readonly activeTaskId: Uuid },
): Effect.Effect<Option.Option<Workflow.Result<unknown, unknown>>> => {
  if (run.activeTaskType === "compile")
    return workflows.compile.poll({
      intentId: run.activeTaskId,
      vaultId,
      pipelineRunId: run.id,
    });
  if (run.activeTaskType === "staged_file_ingest")
    return workflows.stagedFileIngest.poll({
      vaultId,
      batchId: run.activeTaskId,
      pipelineRunId: run.activeTaskId,
      files: [],
    });
  if (run.activeTaskType === "url_ingest")
    return workflows.urlIngest.poll({ vaultId, pipelineRunId: run.activeTaskId });
  return Effect.succeed(Option.none());
};

const failureOf = (result: Option.Option<Workflow.Result<unknown, unknown>>) => {
  if (Option.isNone(result) || result.value._tag !== "Complete") return undefined;
  return failedCause(result.value.exit).pipe(
    Option.map((cause) => formatError(causeDetails(cause))),
    Option.getOrUndefined,
  );
};

const settleVaultRuns = (db: VaultDatabase) =>
  Effect.gen(function* () {
    const pipeline = yield* PipelineRunsService;
    const logger = yield* StructuredLogger;
    const workflows = yield* runWorkflows;
    const vaultId = db.vaultId;
    const active = yield* db.query((d) =>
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
    );
    const exists = (rows: readonly unknown[]) => rows.length > 0;
    const continueWork = (run: ActiveRun) =>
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
              vaultId,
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
            yield* workflows.urlIngest.start({ vaultId, pipelineRunId: task });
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
    const settled: Uuid[] = [];
    for (const run of active) {
      const result =
        run.activeTaskId === null
          ? Option.none<Workflow.Result<unknown, unknown>>()
          : yield* pollTask(workflows, vaultId, { ...run, activeTaskId: run.activeTaskId });
      const failure = failureOf(result);
      if (failure !== undefined) {
        yield* logger.warn("pipeline_run.settled_from_workflow", {
          pipeline_run_id: run.id,
          vault_id: vaultId,
          active_task_type: run.activeTaskType ?? "",
          error_message: failure,
        });
        yield* pipeline.fail(vaultId, run.id, failure);
        settled.push(run.id);
        continue;
      }
      if (Option.isSome(result) || (yield* continueWork(run))) continue;
      yield* logger.warn("pipeline_run.lost", {
        pipeline_run_id: run.id,
        vault_id: vaultId,
        active_task_type: run.activeTaskType ?? "",
      });
      yield* pipeline.fail(vaultId, run.id, LOST_RUN_ERROR);
      settled.push(run.id);
    }
    return settled;
  });

export const settleRuns = Effect.gen(function* () {
  const vaultFiles = yield* VaultFiles;
  const settled: Uuid[] = [];
  for (const db of yield* vaultFiles.all) settled.push(...(yield* settleVaultRuns(db)));
  return settled;
});

export const RunSettlementLoopLive = Layer.effectDiscard(
  backgroundLoop({
    failureEvent: "run_settlement_tick_failed",
    interval: SETTLEMENT_INTERVAL,
    tick: settleRuns,
  }),
);
