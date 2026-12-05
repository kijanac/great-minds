import { type VaultDatabase, prompts } from "@great-minds/database";
import { Context, Data, Effect, Layer, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { AppConfig, optionalRedactedValue } from "./config.ts";

const COST_LOOKUP_BACKOFF = "100 millis";
const COST_LOOKUP_RETRIES = 4;

export const recordPrompt = (db: VaultDatabase, hash: string, content: string) =>
  db.write((d) => d.insert(prompts).values({ hash, content }).onConflictDoNothing());

type CostLookupShape = {
  readonly lookupGenerationCost: (generationId: string) => Effect.Effect<number | null, unknown>;
};

export class CostLookupService extends Context.Service<CostLookupService, CostLookupShape>()(
  "@great-minds/server/CostLookupService",
) {}

class RetryableGenerationStatus extends Data.TaggedError("RetryableGenerationStatus")<{
  readonly status: number;
}> {}

const retryableStatuses = new Set([404, 408, 409, 425, 429, 500, 502, 503, 504]);

const GenerationCost = Schema.Struct({
  data: Schema.Struct({ total_cost: Schema.Number }),
});
const decodeGenerationCost = Schema.decodeUnknownEffect(GenerationCost);

export const CostLookupLive = Layer.effect(
  CostLookupService,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const client = yield* HttpClient.HttpClient;
    const apiKey = optionalRedactedValue(config.openRouterApiKey);
    return {
      lookupGenerationCost: (generationId) => {
        if (apiKey === undefined || generationId.length === 0) {
          return Effect.succeed(null);
        }
        const url = `${config.openRouterApiUrl.replace(/\/$/, "")}/generation?id=${encodeURIComponent(
          generationId,
        )}`;
        return Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(apiKey)),
          );
          if (response.status >= 200 && response.status < 300) {
            const body = yield* decodeGenerationCost(yield* response.json);
            return body.data.total_cost;
          }
          if (retryableStatuses.has(response.status)) {
            return yield* new RetryableGenerationStatus({ status: response.status });
          }
          return null;
        }).pipe(
          Effect.retry({
            schedule: Schedule.exponential(COST_LOOKUP_BACKOFF),
            times: COST_LOOKUP_RETRIES,
            while: (error) => error instanceof RetryableGenerationStatus,
          }),
          Effect.catchIf(
            (error) => error instanceof RetryableGenerationStatus,
            () => Effect.succeed(null),
          ),
        );
      },
    } satisfies CostLookupShape;
  }),
);
