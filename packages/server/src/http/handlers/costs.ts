import { HttpApiBuilder } from "effect/http-api";

import { CostsService } from "../../vaults/costs.ts";
import { asMember, asUser, MountedGreatMindsApi } from "../handler.ts";

export const CostsHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "costs", (handlers) =>
  handlers
    .handle("getUserCosts", ({ query }) =>
      asUser(CostsService, (costs, userId) => costs.forUser(userId, query)),
    )
    .handle("getVaultCosts", ({ params, query }) =>
      asMember(CostsService, params.vault_id, (costs, grant) => costs.forVault(grant, query)),
    ),
);
