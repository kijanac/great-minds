import { Context, Data, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { AppConfig } from "./config.ts";

const WEB_SEARCH_TIMEOUT = "20 seconds";
const REQUESTED_RESULTS = 10;
const RETURNED_RESULTS = 5;
const MAX_CHARS_TOTAL = 15_000;

export type ParallelSearchResult = {
  readonly title: string;
  readonly url: string;
  readonly publishDate: string | null;
  readonly excerpts: readonly string[];
};

export type ParallelSearchInput = {
  readonly objective: string;
  readonly queries: readonly string[];
  readonly afterDate?: string | undefined;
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

const decodeResponse = HttpClientResponse.schemaBodyJson(ParallelSearchResponse);

const requestBody = ({ objective, queries, afterDate, sessionId }: ParallelSearchInput) => ({
  mode: "advanced",
  objective,
  search_queries: queries,
  max_chars_total: MAX_CHARS_TOTAL,
  session_id: sessionId,
  advanced_settings: {
    max_results: REQUESTED_RESULTS,
    ...(afterDate === undefined ? {} : { source_policy: { after_date: afterDate } }),
  },
});

const headline = (title: string) =>
  title
    .toLowerCase()
    .replace(/\s[|–—-]\s[^|–—]*$/u, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const distinctHeadlines = (results: readonly ParallelSearchResult[]) => {
  const seen = new Set<string>();
  return results.filter((result) => {
    const key = headline(result.title);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const searchFailed = (cause: { readonly message: string }) =>
  new ParallelSearchError({ message: `Parallel search failed: ${cause.message}`, cause });

const makeParallelSearch = Effect.gen(function* () {
  const config = yield* AppConfig;
  const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
  return Option.match(config.parallelApiKey, {
    onNone: (): ParallelSearchShape => ({
      hasApiKey: false,
      search: () =>
        Effect.fail(new ParallelSearchError({ message: "Parallel API key is not configured" })),
    }),
    onSome: (apiKey): ParallelSearchShape => ({
      hasApiKey: true,
      search: (input) =>
        Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.post(config.parallelSearchUrl, {
              headers: { "x-api-key": Redacted.value(apiKey) },
            }).pipe(HttpClientRequest.bodyJsonUnsafe(requestBody(input))),
          );
          const body = yield* decodeResponse(response);
          const results = body.results.map((result) => ({
            title: result.title || result.url,
            url: result.url,
            publishDate: result.publish_date ?? null,
            excerpts: result.excerpts,
          }));
          return distinctHeadlines(results).slice(0, RETURNED_RESULTS);
        }).pipe(Effect.timeout(WEB_SEARCH_TIMEOUT), Effect.mapError(searchFailed)),
    }),
  });
});

export const ParallelSearchLive = Layer.effect(ParallelSearchService, makeParallelSearch);
