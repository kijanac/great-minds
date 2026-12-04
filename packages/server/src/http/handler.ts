import { CurrentAuth, GreatMindsApi, type Uuid } from "@great-minds/domain";
import { Context, Effect } from "effect";
import { HttpServerResponse } from "effect/http";

export const MountedGreatMindsApi = GreatMindsApi.prefix("/v1");

export const asUser = <I, S, A, E, R>(
  service: Context.Key<I, S>,
  run: (service: S, userId: Uuid) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const current = yield* CurrentAuth;
    return yield* run(yield* service, current.user_id);
  });

export const jsonResponse = (status: number, body: unknown) =>
  HttpServerResponse.json(body, { status }).pipe(Effect.orDie);
