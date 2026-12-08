import {
  compileIntents,
  VaultFiles,
  type VaultDatabase,
  pipelineRuns,
  vaults,
} from "@great-minds/database";
import { formatError, Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, isNotNull, isNull, notExists, or } from "drizzle-orm";
import { Cause, Clock, Context, DateTime, Duration, Effect, Layer, Option, Schema } from "effect";
import * as DurableClock from "effect/workflow/DurableClock";
import * as Activity from "effect/workflow/Activity";
import * as Workflow from "effect/workflow/Workflow";

import {
  dispatcher,
  reconcileVaults,
  reconcilerLoop,
  workflowHandle,
} from "../platform/durable-operation.ts";
import { AppConfig } from "../platform/config.ts";
import {
  CompilePhaseFailed,
  phaseFailure,
  ValidatedTopic,
  type CompilePhase,
} from "./compile-contract.ts";
import {
  bindIntentRun,
  markIntentDispatched,
  markIntentsSatisfied,
} from "../runs/compile-intent-state.ts";
import { CompilePhases } from "./compile-phases.ts";
import {
  assignRunTask,
  isActiveRun,
  openRun,
  PipelineRunsService,
  RunNotActive,
  unlessRunEnded,
} from "../runs/pipeline-runs.ts";
import { RECONCILER_PAGE, RECONCILE_EVERY } from "../platform/policy.ts";
import { logError, logWarn } from "../platform/logging.ts";
import { PROVIDER_WAIT_LIMIT, ProviderRateLimited, waitAsked } from "../platform/llm.ts";

const SATISFIED_PAGE = 200;

export const CompileWorkflow = Workflow.make("CompileTask", {
  payload: {
    intentId: Uuid,
    vaultId: Uuid,
    pipelineRunId: Uuid,
  },
  idempotencyKey: ({ intentId }) => intentId,
  success: Schema.Void,
  error: Schema.Union([CompilePhaseFailed, RunNotActive]),
});

export const CompileWorkflowLive = CompileWorkflow.toLayer((payload) => {
  const runPhase = <Success extends Schema.Top, E extends { readonly _tag: string }, R>(
    phase: CompilePhase,
    success: Success,
    execute: Effect.Effect<Success["Type"], E, R>,
  ) => {
    let waits = 0;
    const waitOut = (error: CompilePhaseFailed | RunNotActive | ProviderRateLimited) =>
      error._tag !== "ProviderRateLimited"
        ? Effect.succeed(false)
        : Effect.gen(function* () {
            const name = `${phase}-rate-limit-${++waits}`;
            const waitMs = yield* Activity.make({
              name,
              success: Schema.Number,
              execute: Effect.gen(function* () {
                const now = yield* Clock.currentTimeMillis;
                const ms = Duration.toMillis(
                  error.until === undefined ? PROVIDER_WAIT_LIMIT : waitAsked(error, now),
                );
                yield* logWarn("compile_workflow.rate_limited", {
                  vault_id: payload.vaultId,
                  pipeline_run_id: payload.pipelineRunId,
                  step: phase,
                  wait_ms: ms,
                  error_message: error.message,
                });
                const pipeline = yield* PipelineRunsService;
                yield* pipeline.waitUntil(
                  payload.vaultId,
                  payload.pipelineRunId,
                  new Date(now + ms),
                );
                return ms;
              }),
            });
            yield* DurableClock.sleep({ name, duration: Duration.millis(waitMs) });
            yield* Activity.make({
              name: `${name}-over`,
              execute: Effect.gen(function* () {
                const pipeline = yield* PipelineRunsService;
                yield* pipeline.endWait(
                  payload.vaultId,
                  payload.pipelineRunId,
                  yield* DateTime.nowAsDate,
                );
              }),
            });
            return true;
          });
    return Activity.make({
      name: `compile-phase-${phase}`,
      success,
      error: Schema.Union([CompilePhaseFailed, RunNotActive, ProviderRateLimited]),
      // Cancellation guard before each phase's side effects: engine
      // interruption is cooperative, so a cancelled run must also stop at
      // the next phase boundary.
      execute: Effect.gen(function* () {
        const pipeline = yield* PipelineRunsService;
        yield* pipeline.requireActive(payload.vaultId, payload.pipelineRunId);
        return yield* execute;
      }).pipe(
        Effect.catchCause(
          unlessRunEnded(payload.pipelineRunId, (cause) =>
            Effect.gen(function* () {
              const squashed = Cause.squash(cause);
              if (squashed instanceof ProviderRateLimited) return yield* squashed;
              const failure = phaseFailure(phase, squashed);
              const pipeline = yield* PipelineRunsService;
              const formatted = formatError(failure);
              yield* logError("compile_workflow.phase_failed", {
                vault_id: payload.vaultId,
                pipeline_run_id: payload.pipelineRunId,
                intent_id: payload.intentId,
                step: phase,
                error_type: failure.errorType,
                error_message: failure.message,
              });
              yield* pipeline.fail(payload.vaultId, payload.pipelineRunId, formatted);
              return yield* failure;
            }),
          ),
        ),
      ),
    }).pipe(
      Activity.retry({ while: waitOut }),
      Effect.catchTag("ProviderRateLimited", (error) => Effect.die(error)),
    );
  };

  const phases = Effect.gen(function* () {
    const service = yield* CompilePhases;
    const vaultId = payload.vaultId;
    const runId = payload.pipelineRunId;
    yield* runPhase("ingest", Schema.Void, service.ingest(vaultId, runId));
    const library = Effect.gen(function* () {
      yield* runPhase("extract", Schema.Void, service.extract(vaultId, runId));
      const topics = yield* runPhase(
        "abstract",
        Schema.Array(ValidatedTopic),
        service.abstract(vaultId, runId),
      );
      if (topics.length === 0) return;
      yield* runPhase("derive", Schema.Void, service.derive(vaultId, runId, topics));
      yield* runPhase("render", Schema.Void, service.render(vaultId, runId, topics));
    });
    yield* Effect.all([runPhase("index", Schema.Void, service.index(vaultId, runId)), library], {
      concurrency: "unbounded",
      discard: true,
    });
    yield* runPhase("publish", Schema.Void, service.publish(vaultId, runId));
  });
  return phases;
});

export const makeCompileCanceller = Effect.gen(function* () {
  const pipeline = yield* PipelineRunsService;
  const workflow = yield* workflowHandle(CompileWorkflow);
  return (vaultId: Uuid, intentId: Uuid) =>
    Effect.gen(function* () {
      yield* pipeline.cancelCompileIntent(vaultId, intentId);
      const run = yield* pipeline.runOfIntent(vaultId, intentId);
      if (Option.isSome(run))
        yield* workflow.interrupt({ intentId, vaultId, pipelineRunId: run.value.id });
    });
});

type CompileIntentReconcilerShape = {
  readonly reconcileOnce: () => Effect.Effect<{
    readonly satisfied: number;
    readonly dispatched: number;
  }>;
};

export class CompileIntentReconciler extends Context.Service<
  CompileIntentReconciler,
  CompileIntentReconcilerShape
>()("@great-minds/server/CompileIntentReconciler") {}

type Dispatch = {
  readonly intentId: Uuid;
  readonly vaultId: Uuid;
  readonly pipelineRunId: Uuid;
};

export const CompileIntentReconcilerLive = Layer.effect(
  CompileIntentReconciler,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const config = yield* AppConfig;
    const workflow = yield* workflowHandle(CompileWorkflow);

    const markSatisfied = (db: VaultDatabase) =>
      Effect.gen(function* () {
        const terminal = yield* db.query((d) =>
          d
            .select({
              intentId: compileIntents.id,
              pipelineRunId: pipelineRuns.id,
            })
            .from(compileIntents)
            .innerJoin(pipelineRuns, eq(pipelineRuns.id, compileIntents.pipelineRunId))
            .where(
              and(
                isNotNull(compileIntents.dispatchedAt),
                isNull(compileIntents.satisfiedAt),
                inArray(pipelineRuns.status, ["completed", "failed", "cancelled"]),
              ),
            )
            .limit(SATISFIED_PAGE),
        );
        const finished: Uuid[] = [];
        for (const row of terminal) {
          const status = yield* workflow.status({
            intentId: row.intentId,
            vaultId: db.vaultId,
            pipelineRunId: row.pipelineRunId,
          });
          if (status._tag === "Ended") finished.push(row.intentId);
        }
        if (finished.length > 0) {
          yield* db.write((d) => markIntentsSatisfied(d, finished));
        }
        return finished.length;
      });

    const pendingDispatches = (db: VaultDatabase) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          const pending = yield* tx
            .select({
              id: compileIntents.id,
              pipelineRunId: compileIntents.pipelineRunId,
            })
            .from(compileIntents)
            .where(
              and(
                isNull(compileIntents.dispatchedAt),
                notExists(
                  tx.select({ id: vaults.id }).from(vaults).where(isNotNull(vaults.deletedAt)),
                ),
              ),
            )
            .orderBy(asc(compileIntents.createdAt))
            .limit(RECONCILER_PAGE);
          const dispatches: Dispatch[] = [];
          for (const intent of pending) {
            const active = yield* tx
              .select({ id: pipelineRuns.id })
              .from(pipelineRuns)
              .where(and(eq(pipelineRuns.activeTaskType, "compile"), isActiveRun))
              .limit(1);
            if (active.length > 0) {
              continue;
            }
            const runId = intent.pipelineRunId ?? intent.id;
            if (intent.pipelineRunId === null) {
              yield* openRun(tx, {
                id: runId,
                trigger: "manual",
                status: "pending",
                compileIntentId: intent.id,
              });
              yield* bindIntentRun(tx, intent.id, runId);
            }
            dispatches.push({
              intentId: intent.id,
              vaultId: db.vaultId,
              pipelineRunId: runId,
            });
          }
          return dispatches;
        }),
      );

    const { dispatchBestEffort } = dispatcher({
      deferredEvent: "compile_dispatch_deferred",
      fields: (item: Dispatch) => ({ intent_id: item.intentId, vault_id: item.vaultId }),
      start: (item) => workflow.start(item),
      markDispatched: (item) =>
        Effect.gen(function* () {
          const db = vaultFiles.vault(item.vaultId);
          yield* db.write((d) => markIntentDispatched(d, item.intentId));
          yield* db.write((d) =>
            assignRunTask(
              d,
              or(
                eq(pipelineRuns.id, item.pipelineRunId),
                eq(pipelineRuns.compileIntentId, item.intentId),
              ),
              { id: item.intentId, type: "compile" },
            ),
          );
        }),
    });

    return {
      reconcileOnce: () =>
        Effect.gen(function* () {
          let satisfied = 0;
          const dispatched = yield* reconcileVaults(vaultFiles, {
            pending: (db) =>
              Effect.gen(function* () {
                satisfied += yield* markSatisfied(db);
                return yield* pendingDispatches(db);
              }),
            handle: (_db, item) => dispatchBestEffort(item),
            concurrency: config.pipelineConcurrency,
          });
          return { satisfied, dispatched };
        }),
    } satisfies CompileIntentReconcilerShape;
  }),
);

export const CompileIntentReconcilerLoopLive = reconcilerLoop({
  failureEvent: "intent_reconciler_tick_failed",
  interval: RECONCILE_EVERY.dispatch,
  tick: Effect.flatMap(CompileIntentReconciler, (reconciler) => reconciler.reconcileOnce()),
});
