import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

export const withoutTracePropagation = <E, R>(client: HttpClient.HttpClient.With<E, R>) =>
  client.pipe(
    HttpClient.transformResponse(Effect.provideService(HttpClient.TracerPropagationEnabled, false)),
  );

export const HttpClientLive = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, withoutTracePropagation),
).pipe(Layer.provide(FetchHttpClient.layer));
