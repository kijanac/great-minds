import { CurrentAuth, SharedShareDetail } from "@great-minds/domain";
import { Effect, Schema } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { SharesService } from "../../conversations/shares.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

const shareResponse = HttpServerResponse.schemaJson(Schema.toCodecJson(SharedShareDetail));

export const SharesHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "shares", (handlers) =>
  handlers
    .handle("createShare", ({ payload }) =>
      Effect.gen(function* () {
        const shares = yield* SharesService;
        const current = yield* CurrentAuth;
        return yield* shares.create(current.user_id, payload);
      }),
    )
    .handle("listShares", ({ query }) =>
      asUser(SharesService, (shares, userId) => shares.listMine(userId, query)),
    )
    .handle("deleteShare", ({ params }) =>
      asUser(SharesService, (shares, userId) => shares.revoke(userId, params.share_id)),
    )
    .handle("resolveShare", ({ params }) =>
      Effect.gen(function* () {
        const shares = yield* SharesService;
        const detail = yield* shares.resolve(params.token);
        return yield* shareResponse(detail, {
          headers: { "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" },
        }).pipe(Effect.orDie);
      }),
    ),
);
