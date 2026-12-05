import { HttpApiBuilder } from "effect/http-api";

import { SourcesService } from "../../sources/sources.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const SourcesHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "sources",
  (handlers) =>
    handlers
      .handle("listSources", ({ params, query }) =>
        asUser(SourcesService, (sources, userId) =>
          sources.listSources(userId, params.vault_id, query),
        ),
      )
      .handle("querySources", ({ params, payload }) =>
        asUser(SourcesService, (sources, userId) =>
          sources.querySources(userId, params.vault_id, payload),
        ),
      )
      .handle("deleteSource", ({ params }) =>
        asUser(SourcesService, (sources, userId) =>
          sources.deleteSource(userId, params.vault_id, params.source_id),
        ),
      )
      .handle("requestSourceDeletion", ({ params }) =>
        asUser(SourcesService, (sources, userId) =>
          sources.requestSourceDeletion(userId, params.vault_id, params.source_id),
        ),
      ),
);
