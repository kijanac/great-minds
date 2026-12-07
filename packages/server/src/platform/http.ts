import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

export const withoutTracePropagation = Effect.provideService(
  HttpClient.TracerPropagationEnabled,
  false,
);

export const HttpClientLive = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(HttpClient.TracerPropagationEnabled, false)),
);
