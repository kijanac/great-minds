import {
  compileCacheEntries,
  compileIntents,
  VaultFiles,
  type DrizzleClient,
  pipelineRuns,
  topics,
  type TransactionClient,
  wikiArticles,
} from "@great-minds/database";
import {
  type JobResponse,
  type PipelineProgressStep,
  type PipelineStage,
  type PipelineWarning,
  unlessInterrupted,
  Uuid,
} from "@great-minds/domain";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { Array, Cause, Context, Effect, Layer, Option, Schema } from "effect";

import { closeIntent } from "./compile-intent-state.ts";

export const isActiveRun = inArray(pipelineRuns.status, ["pending", "running"]);

type RunTask = { readonly id: Uuid; readonly type: string };

export const openRun = (
  tx: TransactionClient,
  run: {
    readonly id: Uuid;
    readonly trigger: JobResponse["trigger"];
    readonly status: "pending" | "running";
    readonly stage?: PipelineStage;
    readonly task?: RunTask;
    readonly compileIntentId?: Uuid;
  },
) =>
  tx
    .insert(pipelineRuns)
    .values({
      id: run.id,
      trigger: run.trigger,
      status: run.status,
      currentPhase: run.stage?.phase ?? "",
      stages: run.stage === undefined ? [] : [run.stage],
      activeTaskId: run.task?.id,
      activeTaskType: run.task?.type,
      compileIntentId: run.compileIntentId,
    })
    .onConflictDoNothing({ target: pipelineRuns.id })
    .returning({ id: pipelineRuns.id });

export const discardRun = (tx: TransactionClient, runId: Uuid) =>
  tx.delete(pipelineRuns).where(eq(pipelineRuns.id, runId));

export const linkRunToIntent = (tx: TransactionClient, runId: Uuid, intentId: Uuid) =>
  tx
    .update(pipelineRuns)
    .set({ compileIntentId: intentId, updatedAt: sql`now()` })
    .where(eq(pipelineRuns.id, runId));

export const assignRunTask = (
  database: DrizzleClient | TransactionClient,
  where: SQL | undefined,
  task: RunTask,
) =>
  database
    .update(pipelineRuns)
    .set({ activeTaskId: task.id, activeTaskType: task.type, updatedAt: sql`now()` })
    .where(where);

export const endActiveRuns = (
  tx: TransactionClient,
  where: SQL | undefined,
  status: "cancelled" | "failed",
  error: string,
) =>
  tx
    .update(pipelineRuns)
    .set({ status, error, waitingUntil: null, completedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(where, isActiveRun))
    .returning({ id: pipelineRuns.id });

const stageWrite = (stage: PipelineStage) => ({
  currentPhase: stage.phase,
  stages: sql`json_insert((select json_group_array(json(value)) from (select value from json_each(${pipelineRuns.stages}) where value ->> 'phase' <> ${stage.phase} order by key)), '$[#]', json(${JSON.stringify({ phase: stage.phase, steps: stage.steps })}))`,
});

export class RunNotActive extends Schema.TaggedError<RunNotActive>()("RunNotActive", {
  runId: Uuid,
}) {}

type Tagged = { readonly _tag: string };

export const endedByRunNotActive = <C extends Tagged>(cause: Cause.Cause<C>) =>
  cause.reasons.some(
    (reason) => Cause.isFailReason(reason) && reason.error._tag === "RunNotActive",
  );

export const unlessRunEnded = <C extends Tagged, A, E, R>(
  runId: Uuid,
  handle: (cause: Cause.Cause<C>) => Effect.Effect<A, E, R>,
) =>
  unlessInterrupted((cause: Cause.Cause<C>): Effect.Effect<A, E | RunNotActive, R> =>
    endedByRunNotActive(cause) ? Effect.fail(new RunNotActive({ runId })) : handle(cause),
  );

type PipelineRunsServiceShape = {
  readonly cancel: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void>;
  readonly cancelCompileIntent: (vaultId: Uuid, intentId: Uuid) => Effect.Effect<void>;
  readonly requireActive: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void, RunNotActive>;
  readonly updateProgress: (
    vaultId: Uuid,
    runId: Uuid,
    phase: string,
    steps: readonly PipelineProgressStep[],
  ) => Effect.Effect<void>;
  readonly failStage: (
    vaultId: Uuid,
    runId: Uuid,
    stage: PipelineStage,
    error: string,
  ) => Effect.Effect<void>;
  readonly recordWarning: (
    vaultId: Uuid,
    runId: Uuid,
    warning: PipelineWarning,
  ) => Effect.Effect<void>;
  readonly waitUntil: (vaultId: Uuid, runId: Uuid, until: Date) => Effect.Effect<void>;
  readonly endWait: (vaultId: Uuid, runId: Uuid, now: Date) => Effect.Effect<void>;
  readonly fail: (vaultId: Uuid, runId: Uuid, error: string) => Effect.Effect<void>;
  readonly complete: (vaultId: Uuid, runId: Uuid, stage?: PipelineStage) => Effect.Effect<void>;
  readonly runOfIntent: (
    vaultId: Uuid,
    intentId: Uuid,
  ) => Effect.Effect<Option.Option<{ readonly id: Uuid }>>;
  readonly recordOutcome: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void>;
};

export class PipelineRunsService extends Context.Service<
  PipelineRunsService,
  PipelineRunsServiceShape
>()("@great-minds/server/PipelineRunsService") {}

export const progressSteps = (
  labels: Record<string, string>,
  active: string | ReadonlySet<string>,
  options: {
    readonly completed?: ReadonlySet<string>;
    readonly failed?: ReadonlySet<string>;
    readonly counts?: Readonly<Record<string, readonly [number | null, number | null]>>;
    readonly details?: Readonly<Record<string, string>>;
  } = {},
): readonly PipelineProgressStep[] =>
  Object.entries(labels).map(([key, label]) => {
    const [done, total] = options.counts?.[key] ?? [null, null];
    return {
      key,
      label,
      status: options.failed?.has(key)
        ? "failed"
        : options.completed?.has(key)
          ? "completed"
          : (typeof active === "string" ? key === active : active.has(key))
            ? "running"
            : "pending",
      done,
      total,
      detail: options.details?.[key] ?? "",
    };
  });

export const progressStepper = (
  pipeline: Pick<PipelineRunsServiceShape, "updateProgress">,
  vaultId: Uuid,
  runId: Uuid,
  phase: string,
  labels: Record<string, string>,
) => {
  const counts: Record<string, readonly [number, number]> = {};
  const completed = new Set<string>();
  const active = new Set<string>();
  const written = new Map<string, number>();
  const write = () =>
    pipeline.updateProgress(
      vaultId,
      runId,
      phase,
      progressSteps(labels, active, { completed, counts }),
    );
  const open = (step: string, total: number | undefined) => {
    active.add(step);
    written.set(step, total === undefined ? -1 : 0);
    if (total !== undefined) counts[step] = [0, total];
  };
  const start = (step: string, total?: number) =>
    Effect.suspend(() => {
      for (const running of active) completed.add(running);
      active.clear();
      open(step, total);
      return write();
    });
  const alongside = (step: string, total?: number) =>
    Effect.suspend(() => {
      open(step, total);
      return write();
    });
  const done = (step: string) =>
    Effect.suspend(() => {
      active.delete(step);
      completed.add(step);
      return write();
    });
  const progress = (step: string, count: number, total: number) =>
    Effect.suspend(() => {
      counts[step] = [count, total];
      if (!active.has(step)) return Effect.void;
      const last = written.get(step) ?? -1;
      if (count !== total && last >= 0 && count - last < Math.max(1, total / 100))
        return Effect.void;
      written.set(step, count);
      return write();
    });
  const finish = Effect.suspend(() =>
    pipeline.updateProgress(
      vaultId,
      runId,
      phase,
      progressSteps(labels, active, { completed: new Set(Object.keys(labels)), counts }),
    ),
  );
  return { start, alongside, done, progress, finish };
};

export const PipelineRunsServiceLive = Layer.effect(
  PipelineRunsService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const runOrCompileGroup = (runId: Uuid) => sql`(
      ${pipelineRuns.id} = ${runId}
      OR ${pipelineRuns.compileIntentId} = (
        SELECT anchor.compile_intent_id
        FROM pipeline_runs AS anchor
        WHERE anchor.id = ${runId}
      )
    )`;
    const recordOutcome = (database: DrizzleClient | TransactionClient, runId: Uuid, guard?: SQL) =>
      Effect.gen(function* () {
        const target = and(eq(pipelineRuns.id, runId), guard);
        const [run] = yield* database
          .select({ createdAt: pipelineRuns.createdAt })
          .from(pipelineRuns)
          .where(target);
        if (run === undefined) return;
        const articles = yield* database
          .select({
            topicId: wikiArticles.topicId,
            title: wikiArticles.title,
            filePath: wikiArticles.filePath,
            archived: wikiArticles.archived,
            addedRunId: wikiArticles.addedRunId,
            changedRunId: wikiArticles.changedRunId,
            archivedRunId: wikiArticles.archivedRunId,
            supersededBy: topics.supersededBy,
          })
          .from(wikiArticles)
          .innerJoin(topics, eq(topics.topicId, wikiArticles.topicId))
          .where(sql`${wikiArticles.filePath} <> 'wiki/_index.md'`)
          .orderBy(asc(sql`lower(${wikiArticles.title})`));
        const [sources] = yield* database
          .select({ count: sql<number>`count(*)` })
          .from(compileCacheEntries)
          .where(
            and(
              eq(compileCacheEntries.phase, "extract"),
              sql`${compileCacheEntries.createdAt} >= ${run.createdAt}`,
            ),
          );
        const entry = (article: (typeof articles)[number]) => ({
          title: article.title,
          file_path: article.filePath,
        });
        const live = articles.filter((article) => !article.archived);
        const liveByTopic = new Map(live.map((article) => [article.topicId, article]));
        const removedEntry = (article: (typeof articles)[number]) => {
          const successor =
            article.supersededBy === null ? undefined : liveByTopic.get(article.supersededBy);
          return successor === undefined
            ? entry(article)
            : { ...entry(article), merged_into: entry(successor) };
        };
        const added = live.filter((article) => article.addedRunId === runId);
        const changed = live.filter(
          (article) => article.addedRunId !== runId && article.changedRunId === runId,
        );
        const removed = articles.filter(
          (article) => article.archived && article.archivedRunId === runId,
        );
        yield* database
          .update(pipelineRuns)
          .set({
            outcome: {
              sources: sources?.count ?? 0,
              added: added.map(entry),
              changed: changed.map(entry),
              removed: removed.map(removedEntry),
              unchanged: live.length - added.length - changed.length,
            },
          })
          .where(target);
      });

    const endWithOutcome = (
      vaultId: Uuid,
      runId: Uuid,
      where: SQL,
      status: "cancelled" | "failed",
      error: string,
    ) =>
      vaultFiles.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          const ended = yield* endActiveRuns(tx, where, status, error);
          if (ended.some((run) => run.id === runId)) yield* recordOutcome(tx, runId);
        }),
      );

    const writeActive = (
      vaultId: Uuid,
      runId: Uuid,
      change: Parameters<ReturnType<DrizzleClient["update"]>["set"]>[0],
    ) =>
      vaultFiles
        .vault(vaultId)
        .write((d) =>
          d
            .update(pipelineRuns)
            .set({ ...change, updatedAt: sql`now()` })
            .where(and(runOrCompileGroup(runId), isActiveRun)),
        )
        .pipe(Effect.asVoid);

    return {
      requireActive: (vaultId, runId) =>
        vaultFiles
          .vault(vaultId)
          .query((d) =>
            d
              .select({ id: pipelineRuns.id })
              .from(pipelineRuns)
              .where(and(eq(pipelineRuns.id, runId), isActiveRun))
              .limit(1),
          )
          .pipe(
            Effect.flatMap((rows) =>
              rows.length === 1 ? Effect.void : Effect.fail(new RunNotActive({ runId })),
            ),
          ),
      cancel: (vaultId, runId) =>
        endWithOutcome(vaultId, runId, eq(pipelineRuns.id, runId), "cancelled", "Update cancelled"),
      cancelCompileIntent: (vaultId, intentId) =>
        vaultFiles.vault(vaultId).transaction((tx) =>
          Effect.gen(function* () {
            const ended = yield* endActiveRuns(
              tx,
              eq(pipelineRuns.compileIntentId, intentId),
              "cancelled",
              "Update cancelled",
            );
            yield* closeIntent(tx, intentId);
            yield* Effect.forEach(ended, (run) => recordOutcome(tx, run.id), { discard: true });
          }),
        ),
      updateProgress: (vaultId, runId, phase, steps) =>
        writeActive(vaultId, runId, { ...stageWrite({ phase, steps }), status: "running" }),
      failStage: (vaultId, runId, stage, error) =>
        writeActive(vaultId, runId, {
          ...stageWrite(stage),
          status: "failed",
          error,
          completedAt: sql`now()`,
        }),
      recordWarning: (vaultId, runId, warning) =>
        writeActive(vaultId, runId, {
          warnings: sql`json_insert((select json_group_array(json(value)) from (select value from json_each(${pipelineRuns.warnings}) where (value ->> 'phase', value ->> 'message') <> (${warning.phase}, ${warning.message}) order by key)), '$[#]', json(${JSON.stringify(warning)}))`,
        }),
      waitUntil: (vaultId, runId, until) =>
        writeActive(vaultId, runId, {
          waitingUntil: sql`max(coalesce(${pipelineRuns.waitingUntil}, ''), ${until.toISOString()})`,
        }),
      endWait: (vaultId, runId, now) =>
        writeActive(vaultId, runId, {
          waitingUntil: sql`case when ${pipelineRuns.waitingUntil} <= ${now.toISOString()} then null else ${pipelineRuns.waitingUntil} end`,
        }),
      fail: (vaultId, runId, error) =>
        endWithOutcome(vaultId, runId, runOrCompileGroup(runId), "failed", error),
      complete: (vaultId, runId, stage) =>
        writeActive(vaultId, runId, {
          ...(stage === undefined ? {} : stageWrite(stage)),
          status: "completed",
          waitingUntil: null,
          completedAt: sql`now()`,
        }),
      runOfIntent: (vaultId, intentId) =>
        vaultFiles
          .vault(vaultId)
          .query((d) =>
            d
              .select({ id: pipelineRuns.id })
              .from(pipelineRuns)
              .innerJoin(compileIntents, eq(compileIntents.pipelineRunId, pipelineRuns.id))
              .where(eq(compileIntents.id, intentId))
              .limit(1),
          )
          .pipe(Effect.map(Array.head)),
      recordOutcome: (vaultId, runId) =>
        vaultFiles.vault(vaultId).write((d) => recordOutcome(d, runId, isActiveRun)),
    } satisfies PipelineRunsServiceShape;
  }),
);
