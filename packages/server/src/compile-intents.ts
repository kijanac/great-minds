import {
  compileIntents,
  VaultFiles,
  type VaultDatabase,
  pipelineRuns,
  vaults,
  type TransactionClient,
} from "@great-minds/database";
import { Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Option, Schema } from "effect";
import * as Activity from "effect/workflow/Activity";
import * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import { backgroundLoop } from "./background-loop.ts";
import { AppConfig } from "./config.ts";
import { formatError } from "./error-details.ts";
import {
  CompilePhaseFailed,
  phaseFailure,
  ValidatedTopic,
  type CompilePhase,
} from "./compile-contract.ts";
import { CompilePhases } from "./compile-phases.ts";
import { StructuredLogger } from "./logging.ts";
import {
  endedByRunNotActive,
  isActiveRun,
  PipelineRunsService,
  RunNotActive,
} from "./pipeline-runs.ts";

export const queueCompile = (tx: TransactionClient, vaultId: Uuid, runId?: Uuid) =>
  Effect.gen(function* () {
    const [intent] = yield* tx
      .insert(compileIntents)
      .values({ vaultId, pipelineRunId: runId })
      .onConflictDoUpdate({
        target: compileIntents.vaultId,
        targetWhere: sql`${compileIntents.dispatchedAt} IS NULL`,
        set: { vaultId: sql`compile_intents.vault_id` },
      })
      .returning({ id: compileIntents.id, pipelineRunId: compileIntents.pipelineRunId });
    if (intent === undefined)
      return yield* Effect.die(new Error("compile intent upsert returned no row"));
    if (runId !== undefined && intent.pipelineRunId === null)
      yield* tx
        .update(compileIntents)
        .set({ pipelineRunId: runId })
        .where(eq(compileIntents.id, intent.id));
    return { id: intent.id, runId: intent.pipelineRunId ?? runId };
  });

export const linkRunToIntent = (tx: TransactionClient, runId: Uuid, intentId: Uuid) =>
  tx
    .update(pipelineRuns)
    .set({ compileIntentId: intentId, updatedAt: sql`now()` })
    .where(eq(pipelineRuns.id, runId));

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

const causeFailure = (phase: CompilePhase, cause: Cause.Cause<unknown>) => {
  const reason = cause.reasons[0];
  if (reason !== undefined && Cause.isFailReason(reason)) return phaseFailure(phase, reason.error);
  if (reason !== undefined && Cause.isDieReason(reason)) {
    return phaseFailure(phase, reason.defect);
  }
  return phaseFailure(phase, Cause.pretty(cause));
};

export const CompileWorkflowLive = CompileWorkflow.toLayer((payload) => {
  const runPhase = <Success extends Schema.Top, R>(
    phase: CompilePhase,
    success: Success,
    execute: Effect.Effect<Success["Type"], unknown, R>,
  ) =>
    Activity.make({
      name: `compile-phase-${phase}`,
      success,
      error: Schema.Union([CompilePhaseFailed, RunNotActive]),
      // Cancellation guard before each phase's side effects: engine
      // interruption is cooperative, so a cancelled run must also stop at
      // the next phase boundary.
      execute: Effect.gen(function* () {
        const pipeline = yield* PipelineRunsService;
        yield* pipeline.requireActive(payload.vaultId, payload.pipelineRunId);
        return yield* execute;
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.gen(function* () {
            if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt;
            if (endedByRunNotActive(cause))
              return yield* new RunNotActive({ runId: payload.pipelineRunId });
            const failure = causeFailure(phase, cause);
            const pipeline = yield* PipelineRunsService;
            const logger = yield* StructuredLogger;
            const formatted = formatError(failure);
            yield* logger.error("compile_workflow.phase_failed", {
              vault_id: payload.vaultId,
              pipeline_run_id: payload.pipelineRunId,
              intent_id: payload.intentId,
              step: phase,
              error_type: failure.errorType,
              error_message: failure.message,
            });
            yield* pipeline.failPreservingProgress(
              payload.vaultId,
              payload.pipelineRunId,
              formatted,
            );
            return yield* failure;
          }),
        ),
      ),
    });

  const phases = Effect.gen(function* () {
    const service = yield* CompilePhases;
    const vaultId = payload.vaultId;
    const runId = payload.pipelineRunId;
    yield* runPhase("ingest", Schema.Void, service.ingest(vaultId, runId));
    yield* runPhase("extract", Schema.Void, service.extract(vaultId, runId));
    const validated = yield* runPhase(
      "abstract",
      Schema.Array(ValidatedTopic),
      service.abstract(vaultId, runId),
    );
    if (validated.length > 0) {
      yield* runPhase("derive", Schema.Void, service.derive(vaultId, runId, validated));
      yield* runPhase("render", Schema.Void, service.render(vaultId, runId, validated));
    }
    yield* runPhase("publish", Schema.Void, service.publish(vaultId, runId));
  });
  return phases;
});

export const cancelCompileWorkflow = (vaultId: Uuid, intentId: Uuid) =>
  Effect.gen(function* () {
    const pipeline = yield* PipelineRunsService;
    const engine = yield* WorkflowEngine.WorkflowEngine;
    yield* pipeline.cancelCompileIntent(vaultId, intentId);
    const run = yield* pipeline.runOfIntent(vaultId, intentId);
    if (run === undefined) return;
    yield* engine.interruptUnsafe(
      CompileWorkflow,
      yield* CompileWorkflow.executionId({ intentId, vaultId: run.vaultId, pipelineRunId: run.id }),
    );
  });

type CompileIntentReconcilerShape = {
  readonly reconcileOnce: () => Effect.Effect<
    { readonly satisfied: number; readonly dispatched: number },
    never,
    WorkflowEngine.WorkflowEngine
  >;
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

    const markSatisfied = (db: VaultDatabase) =>
      Effect.gen(function* () {
        const terminal = yield* db.query((d) =>
          d
            .select({
              intentId: compileIntents.id,
              vaultId: compileIntents.vaultId,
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
            .limit(200),
        );
        const finished: Uuid[] = [];
        for (const row of terminal) {
          const executionId = yield* CompileWorkflow.executionId({
            intentId: row.intentId,
            vaultId: row.vaultId,
            pipelineRunId: row.pipelineRunId,
          });
          const result = yield* CompileWorkflow.poll(executionId);
          if (Option.isSome(result) && result.value._tag === "Complete")
            finished.push(row.intentId);
        }
        if (finished.length > 0) {
          yield* db.write((d) =>
            d
              .update(compileIntents)
              .set({ satisfiedAt: sql`now()` })
              .where(inArray(compileIntents.id, finished)),
          );
        }
        return finished.length;
      });

    const pendingDispatches = (db: VaultDatabase) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          const pending = yield* tx
            .select({
              id: compileIntents.id,
              vaultId: compileIntents.vaultId,
              pipelineRunId: compileIntents.pipelineRunId,
            })
            .from(compileIntents)
            .where(
              and(
                isNull(compileIntents.dispatchedAt),
                notExists(
                  tx
                    .select({ id: vaults.id })
                    .from(vaults)
                    .where(and(eq(vaults.id, compileIntents.vaultId), isNotNull(vaults.deletedAt))),
                ),
              ),
            )
            .orderBy(asc(compileIntents.createdAt))
            .limit(100);
          const dispatches: Dispatch[] = [];
          for (const intent of pending) {
            const active = yield* tx
              .select({ id: pipelineRuns.id })
              .from(pipelineRuns)
              .where(
                and(
                  eq(pipelineRuns.vaultId, intent.vaultId),
                  eq(pipelineRuns.activeTaskType, "compile"),
                  isActiveRun,
                ),
              )
              .limit(1);
            if (active.length > 0) {
              continue;
            }
            const runId = intent.pipelineRunId ?? intent.id;
            if (intent.pipelineRunId === null) {
              yield* tx
                .insert(pipelineRuns)
                .values({
                  id: runId,
                  vaultId: intent.vaultId,
                  trigger: "manual",
                  status: "pending",
                  currentPhase: "",
                  phaseStatus: "",
                  compileIntentId: intent.id,
                })
                .onConflictDoNothing({ target: pipelineRuns.id });
              yield* tx
                .update(compileIntents)
                .set({ pipelineRunId: runId })
                .where(eq(compileIntents.id, intent.id));
            }
            dispatches.push({
              intentId: intent.id,
              vaultId: intent.vaultId,
              pipelineRunId: runId,
            });
          }
          return dispatches;
        }),
      );

    const dispatch = (item: Dispatch) =>
      Effect.gen(function* () {
        yield* CompileWorkflow.execute(
          {
            intentId: item.intentId,
            vaultId: item.vaultId,
            pipelineRunId: item.pipelineRunId,
          },
          { discard: true },
        );
        const db = vaultFiles.vault(item.vaultId);
        yield* db.write((d) =>
          d
            .update(compileIntents)
            .set({ dispatchedAt: sql`now()` })
            .where(eq(compileIntents.id, item.intentId)),
        );
        yield* db.write((d) =>
          d
            .update(pipelineRuns)
            .set({
              activeTaskId: item.intentId,
              activeTaskType: "compile",
              updatedAt: sql`now()`,
            })
            .where(
              or(
                eq(pipelineRuns.id, item.pipelineRunId),
                eq(pipelineRuns.compileIntentId, item.intentId),
              ),
            ),
        );
      });

    return {
      reconcileOnce: () =>
        Effect.gen(function* () {
          const files = yield* vaultFiles.all;
          let satisfied = 0;
          let dispatched = 0;
          for (const db of files) {
            satisfied += yield* markSatisfied(db);
            const dispatches = yield* pendingDispatches(db);
            yield* Effect.forEach(dispatches, dispatch, {
              concurrency: config.pipelineConcurrency,
            });
            dispatched += dispatches.length;
          }
          return { satisfied, dispatched };
        }),
    } satisfies CompileIntentReconcilerShape;
  }),
);

export const CompileIntentReconcilerLoopLive = Layer.effectDiscard(
  Effect.flatMap(CompileIntentReconciler, (reconciler) =>
    backgroundLoop({
      failureEvent: "intent_reconciler_tick_failed",
      interval: "5 seconds",
      tick: reconciler.reconcileOnce(),
    }),
  ),
);
