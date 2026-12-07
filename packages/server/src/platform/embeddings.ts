import { Buffer } from "node:buffer";

import { Context, Data, Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";

import { AppConfig, optionalRedactedValue, resolveModel } from "./config.ts";
import { CostLedger, type CostScope } from "./cost-ledger.ts";
import {
  ModelProviderError,
  priceCost,
  providerRequest,
  rateLimitRetry,
  responseDetail,
  RetryableModelError,
  retryAfterMs,
  transientRetry,
} from "./llm.ts";
import { logWarn } from "./logging.ts";

const embeddingDimensions = 1024;

type EmbeddingsShape = {
  readonly embed: (
    texts: readonly string[],
    scope?: CostScope,
  ) => Effect.Effect<readonly (readonly number[])[], EmbeddingBatchFailed>;
};

export class EmbeddingsService extends Context.Service<EmbeddingsService, EmbeddingsShape>()(
  "@great-minds/server/EmbeddingsService",
) {}

export class EmbeddingBatchFailed extends Data.TaggedError("EmbeddingBatchFailed")<{
  readonly message: string;
  readonly timedOut: boolean;
  readonly cause?: unknown;
}> {}

export const searchQueryInput = (query: string) =>
  `Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:${query}`;

const truncateAndNormalize = (embedding: readonly number[]) => {
  const truncated = embedding.slice(0, embeddingDimensions);
  const norm = Math.hypot(...truncated);
  return norm === 0 ? truncated : truncated.map((value) => value / norm);
};

const invalid = (message: string) => new ModelProviderError({ message });

const float32LeVector = (
  embedding: string,
): Effect.Effect<readonly number[], ModelProviderError> => {
  const bytes = Buffer.from(embedding, "base64");
  if (bytes.length === 0 || bytes.length % Float32Array.BYTES_PER_ELEMENT !== 0)
    return Effect.fail(invalid("embedding provider returned invalid float32 vector bytes"));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoded = Array.from(
    { length: bytes.length / Float32Array.BYTES_PER_ELEMENT },
    (_, index) => view.getFloat32(index * Float32Array.BYTES_PER_ELEMENT, true),
  );
  return decoded.every(Number.isFinite)
    ? Effect.succeed(decoded)
    : Effect.fail(invalid("embedding provider returned non-finite float32 vector data"));
};

const EmbeddingResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      index: Schema.Number,
      embedding: Schema.Union([
        Schema.String.pipe(Schema.check(Schema.isBase64())),
        Schema.NonEmptyArray(Schema.Finite),
      ]),
    }),
  ),
  usage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        prompt_tokens: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        cost: Schema.optionalKey(Schema.NullOr(Schema.Number)),
      }),
    ),
  ),
});

type EmbeddingUsage = {
  readonly promptTokens: number | undefined;
  readonly cost: number | undefined;
};

export const parseEmbeddingResponse = (value: unknown, expectedCount: number) =>
  Effect.gen(function* () {
    const response = yield* Schema.decodeUnknownEffect(EmbeddingResponse)(value).pipe(
      Effect.mapError(
        (error) =>
          new ModelProviderError({
            message: "embedding provider returned an unexpected response shape",
            issue: error.issue,
          }),
      ),
    );
    const ordered = response.data.toSorted((left, right) => left.index - right.index);
    if (
      ordered.length !== expectedCount ||
      ordered.some((item, position) => item.index !== position)
    )
      return yield* invalid("embedding provider returned an unexpected data shape");
    const vectors = yield* Effect.forEach(ordered, (item) =>
      typeof item.embedding === "string"
        ? float32LeVector(item.embedding)
        : Effect.succeed(item.embedding),
    );
    const usage: EmbeddingUsage = {
      promptTokens: response.usage?.prompt_tokens ?? undefined,
      cost: response.usage?.cost ?? undefined,
    };
    return { vectors: vectors.map(truncateAndNormalize), usage };
  });

export const embeddingRequestBody = (
  texts: readonly string[],
  model: string,
  providers: readonly string[] = [],
) => ({
  input: [...texts],
  model,
  encoding_format: "base64" as const,
  ...(providers.length === 0
    ? {}
    : { provider: { order: [...providers], allow_fallbacks: false } }),
});

export const sizedGroups = (texts: readonly string[], limit: number) => {
  const groups: string[][] = [];
  let size = 0;
  for (const text of texts) {
    const last = groups.at(-1);
    if (last === undefined || (last.length > 0 && size + text.length > limit)) {
      groups.push([text]);
      size = text.length;
    } else {
      last.push(text);
      size += text.length;
    }
  }
  return groups;
};

export const EmbeddingsLive = Layer.effect(
  EmbeddingsService,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const ledger = yield* CostLedger;
    const client = yield* HttpClient.HttpClient;
    const target = resolveModel(config, config.embeddingModel);
    const apiKey = optionalRedactedValue(target.provider.apiKey);
    const routing = target.provider.kind === "openrouter" ? config.embeddingProviders : [];
    const embedGroup = (texts: readonly string[], key: string | undefined) =>
      Effect.gen(function* () {
        const json = yield* Effect.gen(function* () {
          const response = yield* client
            .execute(
              providerRequest(
                `${target.provider.url.replace(/\/$/, "")}/embeddings`,
                key,
                embeddingRequestBody(texts, target.model, routing),
              ),
            )
            .pipe(
              Effect.mapError(
                (cause) =>
                  new ModelProviderError({
                    message: "embedding provider request failed",
                    cause,
                    transient: true,
                  }),
              ),
            );
          if (response.status === 429)
            return yield* new RetryableModelError({
              message: `embedding provider rate limited request (${yield* responseDetail(response)})`,
              retryAfterMs: retryAfterMs(response.headers),
            });
          if (response.status < 200 || response.status > 299)
            return yield* new ModelProviderError({
              message: `embedding provider returned ${yield* responseDetail(response)}`,
              transient: response.status >= 500,
            });
          return yield* response.json.pipe(
            Effect.mapError(
              (cause) =>
                new ModelProviderError({
                  message: "embedding provider returned an unreadable response",
                  cause,
                  transient: true,
                }),
            ),
          );
        }).pipe(
          Effect.timeoutOrElse({
            duration: `${config.embeddingTimeoutSeconds} seconds`,
            orElse: () =>
              Effect.fail(
                new ModelProviderError({
                  message: `embedding provider gave no complete response within ${config.embeddingTimeoutSeconds} s`,
                  transient: true,
                  timedOut: true,
                }),
              ),
          }),
        );
        return yield* parseEmbeddingResponse(json, texts.length);
      }).pipe(
        Effect.retry(rateLimitRetry),
        Effect.retry(transientRetry),
        Effect.mapError(
          (error) =>
            new EmbeddingBatchFailed({
              message: error.message,
              timedOut: error._tag === "ModelProviderError" && error.timedOut === true,
              cause: error,
            }),
        ),
      );
    const record = (scope: CostScope | undefined, usage: EmbeddingUsage) => {
      const cost = usage.cost ?? priceCost(target.price, usage.promptTokens, 0);
      if (scope === undefined) return Effect.void;
      if (cost === undefined)
        return logWarn("embedding_cost_unknown", {
          model: config.embeddingModel,
          phase: scope.phase,
          prompt_tokens: usage.promptTokens ?? -1,
        });
      return ledger.record({
        ...scope,
        model: config.embeddingModel,
        promptTokens: usage.promptTokens,
        costUsd: cost,
      });
    };
    return {
      embed: (texts, scope) =>
        apiKey === undefined && target.provider.kind === "openrouter"
          ? Effect.fail(
              new EmbeddingBatchFailed({
                message: "OpenRouter API key is not configured",
                timedOut: false,
              }),
            )
          : Effect.forEach(sizedGroups(texts, config.embeddingRequestChars), (group) =>
              embedGroup(group, apiKey).pipe(
                Effect.tap((result) => record(scope, result.usage)),
                Effect.map((result) => result.vectors),
              ),
            ).pipe(Effect.map((groups) => groups.flat())),
    } satisfies EmbeddingsShape;
  }),
);
