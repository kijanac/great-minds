import {
  compileCacheEntries,
  type VaultDatabase,
  type TransactionClient,
  type DatabaseHandle,
} from "@great-minds/database";
import { insertCost, ownerOf } from "../platform/cost-ledger.ts";
import type { Uuid } from "@great-minds/domain";
import { and, eq, sql } from "drizzle-orm";
import { errorDetails } from "@great-minds/domain";
import { Effect, Exit, Request, RequestResolver, Schema } from "effect";

import type { ReasoningEffort } from "../platform/config.ts";
import { contentHash } from "../platform/crypto.ts";
import { type Failures, SET_ASIDE_AFTER, sortedFailures } from "./failure-ledger.ts";
import { failedAttempts, recordFailure, saveCacheEntry } from "./compile-cache.ts";
import {
  type LanguageModel,
  type LlmMessage,
  type ProviderRateLimited,
  stripJsonFence,
} from "../platform/llm.ts";
import { logWarn } from "../platform/logging.ts";

export type AskRequest<A, I> = {
  readonly kind: string;
  readonly model: string;
  readonly messages: readonly LlmMessage[];
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly responseFormat: Record<string, unknown>;
  readonly answer: Schema.Codec<A, I>;
};

export class AskFailed extends Schema.TaggedError<AskFailed>()("AskFailed", {
  kind: Schema.String,
  reason: Schema.Literals(["provider", "truncated", "malformed", "set_aside"] as const),
  message: Schema.String,
}) {}

export const orNoted =
  <A>(failures: Failures, item: string, fallback: A) =>
  (effect: Effect.Effect<A, AskFailed | ProviderRateLimited>) =>
    effect.pipe(
      Effect.catchTag("AskFailed", (error) =>
        Effect.sync(() => {
          (error.reason === "set_aside" ? failures.setAside : failures.failed).push(item);
          return fallback;
        }),
      ),
    );

export const failuresOf = (
  failed: ReadonlyArray<{ readonly item: string; readonly reason: AskFailed["reason"] }>,
): Failures => {
  const items = (setAside: boolean) =>
    failed.flatMap((failure) =>
      (failure.reason === "set_aside") === setAside ? [failure.item] : [],
    );
  return sortedFailures({ failed: items(false), setAside: items(true) });
};

export type Progress = (step: string, done: number, total: number) => Effect.Effect<void>;

class SavedAnswer extends Request.TaggedClass("SavedAnswer")<
  { readonly phase: string; readonly key: string },
  unknown
> {}

export type AskRunner = {
  readonly ask: <A, I>(
    request: AskRequest<A, I>,
  ) => Effect.Effect<A, AskFailed | ProviderRateLimited>;
  readonly recall: <A, I>(
    kind: string,
    key: string,
    codec: Schema.Codec<A, I>,
  ) => Effect.Effect<A | undefined>;
  readonly keep: <A, I>(
    kind: string,
    key: string,
    codec: Schema.Codec<A, I>,
    value: A,
  ) => Effect.Effect<void>;
};

export const askKey = (request: AskRequest<unknown, unknown>) =>
  contentHash(
    JSON.stringify({
      model: request.model,
      messages: request.messages,
      temperature: request.temperature ?? null,
      reasoningEffort: request.reasoningEffort ?? null,
      responseFormat: request.responseFormat,
    }),
  );

export const makeAskRunner = (
  dependencies: {
    readonly account: DatabaseHandle;
    readonly db: VaultDatabase;
    readonly languageModel: LanguageModel["Service"];
  },
  scope: { readonly vaultId: Uuid; readonly runId: Uuid },
) =>
  Effect.gen(function* () {
    const { account, db, languageModel } = dependencies;
    const savedAnswers = RequestResolver.makeGrouped<SavedAnswer, string>({
      key: (entry) => entry.request.phase,
      resolver: (entries, phase) =>
        Effect.gen(function* () {
          const keys = JSON.stringify(entries.map((entry) => entry.request.key));
          const rows = yield* db.query((d) =>
            d
              .select({ cacheKey: compileCacheEntries.cacheKey, value: compileCacheEntries.value })
              .from(compileCacheEntries)
              .where(
                and(
                  eq(compileCacheEntries.phase, phase),
                  sql`${compileCacheEntries.cacheKey} in (select value from json_each(${keys}))`,
                ),
              ),
          );
          const found = new Map(rows.map((row) => [row.cacheKey, row.value]));
          for (const entry of entries)
            entry.completeUnsafe(Exit.succeed(found.get(entry.request.key)));
        }),
    });

    const saved = <A, I>(phase: string, key: string, answer: Schema.Codec<A, I>) =>
      Effect.request(new SavedAnswer({ phase, key }), savedAnswers).pipe(
        Effect.flatMap((value) =>
          value === undefined
            ? Effect.succeed(undefined)
            : Schema.decodeUnknownEffect(answer)(value).pipe(Effect.orDie),
        ),
      );

    const answerRow = <A, I>(kind: string, key: string, codec: Schema.Codec<A, I>, value: A) =>
      Schema.encodeEffect(codec)(value).pipe(
        Effect.orDie,
        Effect.map((encoded) => ({
          phase: `ask:${kind}`,
          cacheKey: key,
          value: encoded,
        })),
      );

    const keep = <A, I>(kind: string, key: string, codec: Schema.Codec<A, I>, value: A) =>
      Effect.gen(function* () {
        const row = yield* answerRow(kind, key, codec, value);
        yield* db.write((d) => saveCacheEntry(d, row));
      });

    const ask = <A, I>(request: AskRequest<A, I>) =>
      Effect.gen(function* () {
        const phase = `ask:${request.kind}`;
        const key = askKey(request);
        const reused = yield* saved(phase, key, request.answer);
        if (reused !== undefined) return reused;
        const attempts = yield* failedAttempts(db, phase, key);
        if (attempts >= SET_ASIDE_AFTER)
          return yield* new AskFailed({
            kind: request.kind,
            reason: "set_aside",
            message: `set aside after ${attempts} failed attempts on this input`,
          });
        const completion = yield* languageModel
          .complete({
            model: request.model,
            messages: request.messages,
            temperature: request.temperature,
            reasoningEffort: request.reasoningEffort,
            responseFormat: request.responseFormat,
            requestProfile: "compile",
            sessionId: `compile-${scope.runId}`,
          })
          .pipe(
            Effect.catchTag("ModelProviderError", (error) =>
              Effect.fail(
                new AskFailed({
                  kind: request.kind,
                  reason: "provider",
                  message: errorDetails(error).message,
                }),
              ),
            ),
          );
        const outcome = yield* Effect.result(
          completion.finishReason === "length"
            ? Effect.fail(
                new AskFailed({
                  kind: request.kind,
                  reason: "truncated",
                  message: `${request.model} stopped at its output limit`,
                }),
              )
            : Schema.decodeEffect(Schema.fromJsonString(request.answer))(
                stripJsonFence(completion.text.trim()),
              ).pipe(
                Effect.mapError(
                  (error) =>
                    new AskFailed({
                      kind: request.kind,
                      reason: "malformed",
                      message: error.message,
                    }),
                ),
              ),
        );
        const saveOutcome =
          outcome._tag === "Failure"
            ? (tx: TransactionClient) => recordFailure(tx, phase, key, outcome.failure)
            : yield* Effect.map(
                answerRow(request.kind, key, request.answer, outcome.success),
                (row) => (tx: TransactionClient) => saveCacheEntry(tx, row),
              );
        yield* insertCost(account, yield* ownerOf(db), {
          vaultId: scope.vaultId,
          eventType: "compile",
          phase,
          model: request.model,
          promptHash: key,
          runId: scope.runId,
          correlationId: `compile-${scope.runId}`,
          promptTokens: completion.usage?.promptTokens ?? null,
          completionTokens: completion.usage?.completionTokens ?? null,
          costUsd: (completion.usage?.cost ?? 0).toFixed(6),
          generationId: completion.generationId ?? null,
        });
        yield* db.transaction(saveOutcome);
        if (outcome._tag === "Failure") return yield* outcome.failure;
        return outcome.success;
      }).pipe(
        Effect.tapError((error) =>
          error._tag === "AskFailed"
            ? logWarn("ask_failed", {
                vault_id: scope.vaultId,
                run_id: scope.runId,
                kind: error.kind,
                reason: error.reason,
                error: error.message,
              })
            : Effect.void,
        ),
      );

    return {
      ask,
      recall: (kind, key, codec) => saved(`ask:${kind}`, key, codec),
      keep,
    } satisfies AskRunner;
  });
