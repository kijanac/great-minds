import { compileIntents, type DrizzleClient, type TransactionClient } from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { eq, inArray, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";

type Writer = DrizzleClient | TransactionClient;

export const bindIntentRun = (tx: TransactionClient, intentId: Uuid, runId: Uuid) =>
  tx.update(compileIntents).set({ pipelineRunId: runId }).where(eq(compileIntents.id, intentId));

export const queueCompile = (tx: TransactionClient, runId?: Uuid) =>
  Effect.gen(function* () {
    const columns = { id: compileIntents.id, pipelineRunId: compileIntents.pipelineRunId };
    const pending = yield* tx
      .select(columns)
      .from(compileIntents)
      .where(isNull(compileIntents.dispatchedAt))
      .limit(1);
    const [intent] =
      pending.length > 0
        ? pending
        : yield* tx.insert(compileIntents).values({ pipelineRunId: runId }).returning(columns);
    if (intent === undefined)
      return yield* Effect.die(new Error("compile intent insert returned no row"));
    if (runId !== undefined && intent.pipelineRunId === null)
      yield* bindIntentRun(tx, intent.id, runId);
    return { id: intent.id, runId: intent.pipelineRunId ?? runId };
  });

export const markIntentDispatched = (db: Writer, intentId: Uuid) =>
  db
    .update(compileIntents)
    .set({ dispatchedAt: sql`now()` })
    .where(eq(compileIntents.id, intentId));

export const markIntentsSatisfied = (db: Writer, intentIds: readonly Uuid[]) =>
  db
    .update(compileIntents)
    .set({ satisfiedAt: sql`now()` })
    .where(inArray(compileIntents.id, [...intentIds]));

export const closeIntent = (tx: TransactionClient, intentId: Uuid) =>
  tx
    .update(compileIntents)
    .set({
      dispatchedAt: sql`coalesce(${compileIntents.dispatchedAt}, now())`,
      satisfiedAt: sql`coalesce(${compileIntents.satisfiedAt}, now())`,
    })
    .where(eq(compileIntents.id, intentId));
