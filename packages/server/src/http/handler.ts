import { CurrentAuth, GreatMindsApi, type Uuid } from "@great-minds/domain";
import { Context, Effect } from "effect";
import { HttpServerResponse } from "effect/http";

import { grantEditor, grantMember, grantOwner } from "../vaults/vault-access.ts";

export const MountedGreatMindsApi = GreatMindsApi.prefix("/v1");

export const asUser = <I, S, A, E, R>(
  service: Context.Key<I, S>,
  run: (service: S, userId: Uuid) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const current = yield* CurrentAuth;
    return yield* run(yield* service, current.user_id);
  });

const withGrant =
  <G, GE, GR>(grant: (vaultId: Uuid) => Effect.Effect<G, GE, GR>) =>
  <I, S, A, E, R>(
    service: Context.Key<I, S>,
    vaultId: Uuid,
    run: (service: S, grant: G) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const granted = yield* grant(vaultId);
      return yield* run(yield* service, granted);
    });

export const asMember = withGrant((vaultId) => grantMember(vaultId));
export const asEditor = withGrant(grantEditor);
export const asOwner = withGrant(grantOwner);

export const jsonResponse = (status: number, body: unknown) =>
  HttpServerResponse.json(body, { status }).pipe(Effect.orDie);
