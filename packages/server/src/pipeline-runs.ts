import {
  compileCacheEntries,
  compileIntents,
  Database,
  type DrizzleClient,
  pipelineRuns,
  topics,
  type TransactionClient,
  wikiArticles,
} from "@great-minds/database";
import { type PipelineProgressStep, type PipelineWarning, Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Schema } from "effect";

import { SET_ASIDE_MESSAGE } from "./failure-ledger.ts";

export const isActiveRun = inArray(pipelineRuns.status, ["pending", "running"]);

export class RunNotActive extends Schema.TaggedError<RunNotActive>()("RunNotActive", {
  runId: Uuid,
}) {}

export const endedByRunNotActive = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) => Cause.isFailReason(reason) && reason.error instanceof RunNotActive,
  );

export const LEFT_OUT_MESSAGE = "source files could not be registered and were left out";
export const UNSEARCHABLE_MESSAGE = `documents not searchable (embedding timed out): ${SET_ASIDE_MESSAGE}`;

type PipelineRunsServiceShape = {
  readonly cancel: (runId: Uuid) => Effect.Effect<void>;
  readonly cancelCompileIntent: (intentId: Uuid) => Effect.Effect<void>;
  readonly requireActive: (runId: Uuid) => Effect.Effect<void, RunNotActive>;
  readonly updateProgress: (
    runId: Uuid,
    phase: string,
    phaseStatus: string,
    steps: readonly PipelineProgressStep[],
    error?: string,
  ) => Effect.Effect<void>;
  readonly recordWarning: (runId: Uuid, warning: PipelineWarning) => Effect.Effect<void>;
  readonly failPreservingProgress: (runId: Uuid, error: string) => Effect.Effect<void>;
  readonly complete: (runId: Uuid) => Effect.Effect<void>;
  readonly runOfIntent: (
    intentId: Uuid,
  ) => Effect.Effect<{ readonly id: Uuid; readonly vaultId: Uuid } | undefined>;
  readonly recordOutcome: (runId: Uuid) => Effect.Effect<void>;
};

export class PipelineRunsService extends Context.Service<
  PipelineRunsService,
  PipelineRunsServiceShape
>()("@great-minds/server/PipelineRunsService") {}

export const progressSteps = (
  labels: Record<string, string>,
  active: string,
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
          : key === active
            ? "running"
            : "pending",
      done,
      total,
      detail: options.details?.[key] ?? "",
    };
  });

export const progressStepper = (
  pipeline: Pick<PipelineRunsServiceShape, "updateProgress">,
  runId: Uuid,
  phase: string,
  labels: Record<string, string>,
) => {
  const counts: Record<string, readonly [number, number]> = {};
  const completed = new Set<string>();
  let active = "";
  let written = -1;
  const write = () =>
    pipeline.updateProgress(
      runId,
      phase,
      "progress",
      progressSteps(labels, active, { completed, counts }),
    );
  const start = (step: string, total?: number) =>
    Effect.suspend(() => {
      if (active !== "") completed.add(active);
      active = step;
      written = total === undefined ? -1 : 0;
      if (total !== undefined) counts[step] = [0, total];
      return write();
    });
  const progress = (step: string, done: number, total: number) =>
    Effect.suspend(() => {
      counts[step] = [done, total];
      if (step !== active) return Effect.void;
      if (done !== total && written >= 0 && done - written < Math.max(1, total / 100))
        return Effect.void;
      written = done;
      return write();
    });
  const finish = Effect.suspend(() =>
    pipeline.updateProgress(
      runId,
      phase,
      "completed",
      progressSteps(labels, active, { completed: new Set(Object.keys(labels)), counts }),
    ),
  );
  return { start, progress, finish };
};

export const PipelineRunsServiceLive = Layer.effect(
  PipelineRunsService,
  Effect.gen(function* () {
    const db = yield* Database;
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
          .select({ vaultId: pipelineRuns.vaultId, createdAt: pipelineRuns.createdAt })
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
          .where(
            and(
              eq(wikiArticles.vaultId, run.vaultId),
              sql`${wikiArticles.filePath} <> 'wiki/_index.md'`,
            ),
          )
          .orderBy(asc(sql`lower(${wikiArticles.title})`));
        const [sources] = yield* database
          .select({ count: sql<number>`count(*)::int` })
          .from(compileCacheEntries)
          .where(
            and(
              eq(compileCacheEntries.vaultId, run.vaultId),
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

    const endActive = (
      tx: TransactionClient,
      where: SQL,
      status: "cancelled" | "failed",
      error: string,
    ) =>
      tx
        .update(pipelineRuns)
        .set({
          status,
          phaseStatus: "failed",
          error,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(and(where, isActiveRun))
        .returning({ id: pipelineRuns.id });

    const endWithOutcome = (
      runId: Uuid,
      where: SQL,
      status: "cancelled" | "failed",
      error: string,
    ) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          const ended = yield* endActive(tx, where, status, error);
          if (ended.some((run) => run.id === runId)) yield* recordOutcome(tx, runId);
        }),
      );

    const updateProgress: PipelineRunsServiceShape["updateProgress"] = (
      runId,
      phase,
      phaseStatus,
      steps,
      error,
    ) =>
      db
        .query((d) =>
          d
            .update(pipelineRuns)
            .set({
              currentPhase: phase,
              phaseStatus,
              stages: sql`(
            select coalesce(jsonb_agg(stage order by position), '[]'::jsonb)
            from jsonb_array_elements(${pipelineRuns.stages}) with ordinality as listed(stage, position)
            where stage ->> 'phase' <> ${phase}
          ) || jsonb_build_array(${JSON.stringify({ phase, steps })}::jsonb)`,
              status: phaseStatus === "failed" ? "failed" : "running",
              error,
              completedAt: phaseStatus === "failed" ? sql`now()` : undefined,
              updatedAt: sql`now()`,
            })
            .where(and(runOrCompileGroup(runId), isActiveRun)),
        )
        .pipe(Effect.asVoid);

    return {
      requireActive: (runId) =>
        db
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
      cancel: (runId) =>
        endWithOutcome(runId, eq(pipelineRuns.id, runId), "cancelled", "Update cancelled"),
      cancelCompileIntent: (intentId) =>
        db.transaction((tx) =>
          Effect.gen(function* () {
            const ended = yield* endActive(
              tx,
              eq(pipelineRuns.compileIntentId, intentId),
              "cancelled",
              "Update cancelled",
            );
            yield* tx
              .update(compileIntents)
              .set({
                dispatchedAt: sql`coalesce(${compileIntents.dispatchedAt}, now())`,
                satisfiedAt: sql`coalesce(${compileIntents.satisfiedAt}, now())`,
              })
              .where(eq(compileIntents.id, intentId));
            yield* Effect.forEach(ended, (run) => recordOutcome(tx, run.id), { discard: true });
          }),
        ),
      updateProgress,
      recordWarning: (runId, warning) =>
        db
          .query((d) =>
            d
              .update(pipelineRuns)
              .set({
                warnings: sql`(
              select coalesce(jsonb_agg(listed order by position), '[]'::jsonb)
              from jsonb_array_elements(${pipelineRuns.warnings}) with ordinality as kept(listed, position)
              where (listed ->> 'phase', listed ->> 'message') <> (${warning.phase}, ${warning.message})
            ) || jsonb_build_array(${JSON.stringify(warning)}::jsonb)`,
                updatedAt: sql`now()`,
              })
              .where(and(runOrCompileGroup(runId), isActiveRun)),
          )
          .pipe(Effect.asVoid),
      failPreservingProgress: (runId, error) =>
        endWithOutcome(runId, runOrCompileGroup(runId), "failed", error),
      complete: (runId) =>
        db
          .query((d) =>
            d
              .update(pipelineRuns)
              .set({ status: "completed", completedAt: sql`now()`, updatedAt: sql`now()` })
              .where(and(runOrCompileGroup(runId), isActiveRun)),
          )
          .pipe(Effect.asVoid),
      runOfIntent: (intentId) =>
        db
          .query((d) =>
            d
              .select({ id: pipelineRuns.id, vaultId: pipelineRuns.vaultId })
              .from(pipelineRuns)
              .innerJoin(compileIntents, eq(compileIntents.pipelineRunId, pipelineRuns.id))
              .where(eq(compileIntents.id, intentId))
              .limit(1),
          )
          .pipe(Effect.map((rows) => rows[0])),
      recordOutcome: (runId) => db.query((d) => recordOutcome(d, runId, isActiveRun)),
    } satisfies PipelineRunsServiceShape;
  }),
);
