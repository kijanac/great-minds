import { Forbidden } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { AuthService } from "../../accounts/auth.ts";

import { CostsService } from "../../vaults/costs.ts";
import { asMember, asUser, MountedGreatMindsApi } from "../handler.ts";

export const CostsHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "costs", (handlers) =>
  handlers
    .handle("getUsage", ({ query }) =>
      asUser(CostsService, (costs, userId) =>
        Effect.gen(function* () {
          if (query.scope === "admin" && !(yield* (yield* AuthService).isAdmin(userId)))
            return yield* new Forbidden({
              detail: "Only server administrators can see usage across accounts.",
            });
          return yield* costs.usage(userId, query);
        }),
      ),
    )
    .handle("getUserCosts", ({ query }) =>
      asUser(CostsService, (costs, userId) => costs.forUser(userId, query)),
    )
    .handle("getVaultCosts", ({ params, query }) =>
      asMember(CostsService, params.vault_id, (costs, grant) => costs.forVault(grant, query)),
    ),
);
