import { Context, Data, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AppConfig, optionalRedactedValue } from "./config.ts";

const WEB_SEARCH_TIMEOUT = "20 seconds";
const MAX_RESULTS = 5;
const MAX_CHARS_TOTAL = 7_500;

export type ParallelSearchResult = {
  readonly title: string;
  readonly url: string;
  readonly publishDate: string | null;
  readonly excerpts: readonly string[];
};

export type ParallelSearchInput = {
  readonly objective: string;
  readonly queries: readonly string[];
  readonly afterDate?: string;
  readonly sessionId: string;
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
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      publish_date: Schema.optionalKey(Schema.NullOr(Schema.String)),
      excerpts: Schema.Array(Schema.String),
    }),
  ),
});

const searchFailed = (cause: unknown) =>
  new ParallelSearchError({ message: "Parallel search failed", cause });

export const searchRequestBody = ({
  objective,
  queries,
  afterDate,
  sessionId,
}: ParallelSearchInput) => ({
  mode: "advanced",
  objective,
  search_queries: queries,
  max_chars_total: MAX_CHARS_TOTAL,
  session_id: sessionId,
  advanced_settings: {
    max_results: MAX_RESULTS,
    ...(afterDate === undefined ? {} : { source_policy: { after_date: afterDate } }),
  },
});

export const ParallelSearchLive = Layer.effect(
  ParallelSearchService,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const client = yield* HttpClient.HttpClient;
    const apiKey = optionalRedactedValue(config.parallelApiKey);
    return {
      hasApiKey: apiKey !== undefined,
      search: (input) =>
        Effect.gen(function* () {
          if (apiKey === undefined)
            return yield* new ParallelSearchError({
              message: "Parallel API key is not configured",
            });
          const json = yield* Effect.gen(function* () {
            const response = yield* client
              .execute(
                HttpClientRequest.post(config.parallelSearchUrl, {
                  headers: { "x-api-key": apiKey },
                }).pipe(HttpClientRequest.bodyJsonUnsafe(searchRequestBody(input))),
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
              result.title !== undefined && result.title !== null && result.title.length > 0
                ? result.title
                : result.url,
            url: result.url,
            publishDate: result.publish_date ?? null,
            excerpts: result.excerpts,
          }));
        }),
    } satisfies ParallelSearchShape;
  }),
);
