import { CurrentAuth } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AttentionService } from "../../update/attention.ts";
import { MountedGreatMindsApi } from "../handler.ts";

export const AttentionHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "attention",
  (handlers) =>
    handlers.handle("getAttention", ({ params }) =>
      Effect.gen(function* () {
        const attention = yield* AttentionService;
        const current = yield* CurrentAuth;
        return yield* attention.report(current.user_id, params.vault_id);
      }),
    ),
);
