import { HttpApiBuilder } from "effect/http-api";

import { AttentionService } from "../../update/attention.ts";
import { asMember, MountedGreatMindsApi } from "../handler.ts";

export const AttentionHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "attention",
  (handlers) =>
    handlers.handle("getAttention", ({ params }) =>
      asMember(AttentionService, params.vault_id, (attention, grant) => attention.report(grant)),
    ),
);
