import { Context, Data, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AppConfig, optionalRedactedValue } from "./config.ts";

const WEB_SEARCH_TIMEOUT = "20 seconds";

export type ParallelSearchResult = {
  readonly title: string;
  readonly url: string;
  readonly excerpts: readonly string[];
};

type ParallelSearchInput = {
  readonly question: string;
  readonly query: string;
};

type ParallelSearchShape = {
  readonly hasApiKey: boolean;
  readonly search: (
    input: ParallelSearchInput,
  ) => Effect.Effect<readonly ParallelSearchResult[], ParallelSearchError>;
};

export class ParallelSearchService extends Context.Service<
  ParallelSearchService,
  ParallelSearchShape
>()("@great-minds/server/ParallelSearchService") {}

export class ParallelSearchError extends Data.TaggedError("ParallelSearchError")<{
  readonly message: string;
  readonly cause?: unknown;
  readonly issue?: Schema.SchemaError["issue"];
}> {}

const ParallelSearchResponse = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({
      url: Schema.String,
      title: Schema.optionalKey(Schema.String),
      excerpts: Schema.Array(Schema.String),
    }),
  ),
});

const searchFailed = (cause: unknown) =>
  new ParallelSearchError({ message: "Parallel search failed", cause });

export const ParallelSearchLive = Layer.effect(
  ParallelSearchService,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const client = yield* HttpClient.HttpClient;
    const apiKey = optionalRedactedValue(config.parallelApiKey);
    return {
      hasApiKey: apiKey !== undefined,
      search: ({ question, query }) =>
        Effect.gen(function* () {
          if (apiKey === undefined)
            return yield* new ParallelSearchError({
              message: "Parallel API key is not configured",
            });
          const objective =
            "Find concrete facts — events, dates, figures, named people and " +
            "organizations, and what people concretely said or did — relevant " +
            `to this question: ${question}`;
          const json = yield* Effect.gen(function* () {
            const response = yield* client
              .execute(
                HttpClientRequest.post(config.parallelSearchUrl, {
                  headers: { "x-api-key": apiKey, "parallel-beta": "search-extract-2025-10-10" },
                }).pipe(
                  HttpClientRequest.bodyJsonUnsafe({
                    objective,
                    search_queries: [query],
                    max_results: 5,
                    max_chars_per_result: 1500,
                  }),
                ),
              )
              .pipe(Effect.mapError(searchFailed));
            if (response.status < 200 || response.status > 299)
              return yield* new ParallelSearchError({
                message: `Parallel search returned ${response.status}`,
              });
            return yield* response.json.pipe(Effect.mapError(searchFailed));
          }).pipe(
            Effect.timeout(WEB_SEARCH_TIMEOUT),
            Effect.catchTag("TimeoutError", (error) => Effect.fail(searchFailed(error))),
          );
          const body = yield* Schema.decodeUnknownEffect(ParallelSearchResponse)(json).pipe(
            Effect.mapError(
              (error) =>
                new ParallelSearchError({
                  message: "Parallel search returned an invalid response",
                  issue: error.issue,
                }),
            ),
          );
          return body.results.map((result) => ({
            title:
              result.title !== undefined && result.title.length > 0 ? result.title : result.url,
            url: result.url,
            excerpts: result.excerpts,
          }));
        }),
    } satisfies ParallelSearchShape;
  }),
);
