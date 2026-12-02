import {
  compileCacheEntries,
  type Database,
  llmCostEvents,
  type TransactionClient,
  vaults,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { and, eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import type { ReasoningEffort } from "./config.ts";
import { contentHash } from "./crypto.ts";
import { errorDetails } from "./error-details.ts";
import { type Failures, failedAttempts, recordFailure, SET_ASIDE_AFTER } from "./failure-ledger.ts";
import { type LanguageModel, type LlmMessage, stripJsonFence } from "./llm.ts";
import type { StructuredLogger } from "./logging.ts";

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
  (effect: Effect.Effect<A, AskFailed>) =>
    effect.pipe(
      Effect.catchTag("AskFailed", (error) =>
        Effect.sync(() => {
          (error.reason === "set_aside" ? failures.setAside : failures.failed).push(item);
          return fallback;
        }),
      ),
    );

export type Progress = (step: string, done: number, total: number) => Effect.Effect<void>;

export type AskRunner = {
  readonly ask: <A, I>(request: AskRequest<A, I>) => Effect.Effect<A, AskFailed>;
  readonly preloadKind: (kind: string) => Effect.Effect<void>;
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
    readonly db: Database["Service"];
    readonly languageModel: LanguageModel["Service"];
    readonly logger: StructuredLogger["Service"];
  },
  scope: { readonly vaultId: Uuid; readonly runId: Uuid },
) =>
  Effect.gen(function* () {
    const { db, languageModel, logger } = dependencies;
    const loaded = new Map<string, unknown>();

    const preloadKind = (kind: string) =>
      Effect.gen(function* () {
        const phase = `ask:${kind}`;
        const rows = yield* db.query((d) =>
          d
            .select({ cacheKey: compileCacheEntries.cacheKey, value: compileCacheEntries.value })
            .from(compileCacheEntries)
            .where(
              and(
                eq(compileCacheEntries.vaultId, scope.vaultId),
                eq(compileCacheEntries.phase, phase),
              ),
            ),
        );
        for (const row of rows) loaded.set(`${phase}\u0000${row.cacheKey}`, row.value);
      });

    const decodeSaved = <A, I>(
      phase: string,
      key: string,
      answer: Schema.Codec<A, I>,
      value: unknown,
    ) =>
      Schema.decodeUnknownEffect(answer)(value).pipe(
        Effect.catchTag("SchemaError", (error) =>
          Effect.gen(function* () {
            loaded.delete(`${phase}\u0000${key}`);
            yield* logger.warn("compile_cache.malformed", {
              vault_id: scope.vaultId,
              run_id: scope.runId,
              phase,
              cache_key: key,
              error: error.message,
            });
            yield* db.write((d) =>
              d
                .delete(compileCacheEntries)
                .where(
                  and(
                    eq(compileCacheEntries.vaultId, scope.vaultId),
                    eq(compileCacheEntries.phase, phase),
                    eq(compileCacheEntries.cacheKey, key),
                  ),
                ),
            );
            return undefined;
          }),
        ),
      );

    const saved = <A, I>(phase: string, key: string, answer: Schema.Codec<A, I>) =>
      Effect.gen(function* () {
        const preloaded = loaded.get(`${phase}\u0000${key}`);
        if (preloaded !== undefined) return yield* decodeSaved(phase, key, answer, preloaded);
        const [row] = yield* db.query((d) =>
          d
            .select({ value: compileCacheEntries.value })
            .from(compileCacheEntries)
            .where(
              and(
                eq(compileCacheEntries.vaultId, scope.vaultId),
                eq(compileCacheEntries.phase, phase),
                eq(compileCacheEntries.cacheKey, key),
              ),
            )
            .limit(1),
        );
        if (row === undefined) return undefined;
        return yield* decodeSaved(phase, key, answer, row.value);
      });

    const answerRow = <A, I>(kind: string, key: string, codec: Schema.Codec<A, I>, value: A) =>
      Schema.encodeEffect(codec)(value).pipe(
        Effect.orDie,
        Effect.map((encoded) => ({
          vaultId: scope.vaultId,
          phase: `ask:${kind}`,
          cacheKey: key,
          value: encoded,
        })),
      );

    const keep = <A, I>(kind: string, key: string, codec: Schema.Codec<A, I>, value: A) =>
      Effect.gen(function* () {
        const row = yield* answerRow(kind, key, codec, value);
        yield* db.write((d) => d.insert(compileCacheEntries).values(row).onConflictDoNothing());
      });

    const ask = <A, I>(request: AskRequest<A, I>) =>
      Effect.gen(function* () {
        const phase = `ask:${request.kind}`;
        const key = askKey(request);
        const reused = yield* saved(phase, key, request.answer);
        if (reused !== undefined) return reused;
        const attempts = yield* failedAttempts(db, scope.vaultId, phase, key);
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
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new AskFailed({
                  kind: request.kind,
                  reason: "provider",
                  message: errorDetails(error).message,
                }),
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
            ? (tx: TransactionClient) =>
                recordFailure(tx, scope.vaultId, phase, key, outcome.failure)
            : yield* Effect.map(
                answerRow(request.kind, key, request.answer, outcome.success),
                (row) => (tx: TransactionClient) =>
                  tx
                    .insert(compileCacheEntries)
                    .values(row)
                    .onConflictDoNothing()
                    .pipe(Effect.asVoid),
              );
        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.insert(llmCostEvents).values({
              userId: sql`(select ${vaults.ownerId} from ${vaults} where ${vaults.id} = ${scope.vaultId})`,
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
            yield* saveOutcome(tx);
          }),
        );
        if (outcome._tag === "Failure") return yield* outcome.failure;
        return outcome.success;
      }).pipe(
        Effect.tapError((error) =>
          error._tag === "AskFailed"
            ? logger.warn("ask_failed", {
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
      preloadKind,
      recall: (kind, key, codec) => saved(`ask:${kind}`, key, codec),
      keep,
    } satisfies AskRunner;
  });
