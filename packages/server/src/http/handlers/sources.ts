import { HttpApiBuilder } from "effect/http-api";

import { SourcesService } from "../../sources/sources.ts";
import { asMember, asOwner, MountedGreatMindsApi } from "../handler.ts";

export const SourcesHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "sources",
  (handlers) =>
    handlers
      .handle("listSources", ({ params, query }) =>
        asMember(SourcesService, params.vault_id, (sources, grant) =>
          sources.listSources(grant, query),
        ),
      )
      .handle("querySources", ({ params, payload }) =>
        asMember(SourcesService, params.vault_id, (sources, grant) =>
          sources.querySources(grant, payload),
        ),
      )
      .handle("deleteSource", ({ params }) =>
        asOwner(SourcesService, params.vault_id, (sources, grant) =>
          sources.deleteSource(grant, params.source_id),
        ),
      )
      .handle("requestSourceDeletion", ({ params }) =>
        asMember(SourcesService, params.vault_id, (sources, grant) =>
          sources.requestSourceDeletion(grant, params.source_id),
        ),
      ),
);
