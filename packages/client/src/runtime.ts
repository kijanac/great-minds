import { GreatMindsApi, type DomainError } from "@great-minds/domain";
import { Data, Effect, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { HttpClient } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { AuthClient, AuthMiddlewareClientLive, bearerFrom } from "./auth-middleware.ts";
import type { StreamFailure } from "./sse.ts";

export class ApiError extends Data.TaggedError("ApiError")<{
  readonly message: string;
  readonly cause: unknown;
}> {}

export type RequestFailure = DomainError | ApiError;

type ClientFailure = RequestFailure | HttpClientError.HttpClientError | Schema.SchemaError;

export const decodeInput = <A>(schema: Schema.Decoder<A>, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError((cause) => new ApiError({ message: "Invalid request", cause })),
  );

const transportMessage = (reason: HttpClientError.HttpClientErrorReason): string => {
  switch (reason._tag) {
    case "StatusCodeError":
    case "DecodeError":
      return `Request failed (${reason.response.status})`;
    case "TransportError":
      return "Network error";
    case "EmptyBodyError":
      return "Unexpected response";
    case "EncodeError":
    case "InvalidUrlError":
      return "Invalid request";
  }
};

export const withApiErrors = <A, R>(effect: Effect.Effect<A, ClientFailure, R>) =>
  effect.pipe(
    Effect.catchTags({
      HttpClientError: (error) =>
        Effect.fail(
          new ApiError({
            message: transportMessage(error.reason),
            cause: error,
          }),
        ),
      SchemaError: (error) =>
        Effect.fail(new ApiError({ message: "Unexpected response", cause: error })),
    }),
  );

const withStreamErrors = <A, R>(stream: Stream.Stream<A, StreamFailure | ApiError, R>) =>
  stream.pipe(
    Stream.catchTags({
      HttpClientError: (error) =>
        Stream.fail(
          new ApiError({
            message: transportMessage(error.reason),
            cause: error,
          }),
        ),
      SchemaError: (error) =>
        Stream.fail(new ApiError({ message: "Unexpected response", cause: error })),
      SseError: (error) => Stream.fail(new ApiError({ message: "Stream failed", cause: error })),
      Retry: (retry) => Stream.fail(new ApiError({ message: "Stream interrupted", cause: retry })),
    }),
  );

const aborted = (signal: AbortSignal) =>
  Effect.callback<never, DOMException>((resume) => {
    const finish = () =>
      resume(Effect.fail(new DOMException("The operation was aborted", "AbortError")));
    if (signal.aborted) return finish();
    signal.addEventListener("abort", finish, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", finish));
  });

export interface RunOptions {
  readonly signal?: AbortSignal;
}

export interface ApiOptions {
  readonly baseUrl: string;
  readonly fetch: typeof globalThis.fetch;
  readonly token?: Effect.Effect<string | null>;
}

export const makeApi = (options: ApiOptions) => {
  const transport = Layer.mergeAll(
    FetchHttpClient.layer,
    Layer.succeed(FetchHttpClient.Fetch, options.fetch),
    Layer.succeed(HttpClient.TracerPropagationEnabled, false),
  );
  const authentication = Layer.succeed(
    AuthClient,
    bearerFrom(options.token ?? Effect.succeed(null)),
  ).pipe(Layer.provideMerge(transport));
  const services = AuthMiddlewareClientLive.pipe(Layer.provideMerge(authentication));
  const runtime = ManagedRuntime.make(services);
  const context = runtime.runSync(runtime.contextEffect);
  type Services = Layer.Success<typeof services>;
  const api = runtime.runSync(HttpApiClient.make(GreatMindsApi, { baseUrl: options.baseUrl }));
  const transportClient = runtime.runSync(HttpClient.HttpClient);
  const externalHttp = transportClient;

  const use = <A>(effect: Effect.Effect<A, ClientFailure, Services>) =>
    withApiErrors(effect).pipe(Effect.provideContext(context));

  const follow = <A>(source: Stream.Stream<A, StreamFailure | ApiError, Services>) =>
    withStreamErrors(source).pipe(Stream.provideContext(context));

  const run = <A>(effect: Effect.Effect<A, ClientFailure, Services>, runOptions?: RunOptions) =>
    Effect.runPromise(
      runOptions?.signal === undefined
        ? use(effect)
        : Effect.raceFirst(aborted(runOptions.signal), use(effect)),
    );

  const stream = <A>(
    source: Stream.Stream<A, StreamFailure | ApiError, Services>,
    signal?: AbortSignal,
  ): AsyncIterable<A> =>
    Stream.toAsyncIterable(
      signal === undefined ? follow(source) : Stream.interruptWhen(follow(source), aborted(signal)),
    );

  const fork = <A, E>(effect: Effect.Effect<A, E, Services>) => runtime.runFork(effect);

  return { api, externalHttp, run, fork, stream, use, follow };
};

export type Api = ReturnType<typeof makeApi>["api"];
