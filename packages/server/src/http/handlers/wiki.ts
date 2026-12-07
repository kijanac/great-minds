import { HttpApiBuilder } from "effect/http-api";

import { WikiService } from "../../library/wiki.ts";
import { asMember, MountedGreatMindsApi } from "../handler.ts";

export const WikiHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "wiki", (handlers) =>
  handlers
    .handle("listWikiArticles", ({ params, query }) =>
      asMember(WikiService, params.vault_id, (wiki, grant) => wiki.listArticles(grant, query)),
    )
    .handle("getWikiContents", ({ params }) =>
      asMember(WikiService, params.vault_id, (wiki, grant) => wiki.contents(grant)),
    )
    .handle("listRecentWikiArticles", ({ params, query }) =>
      asMember(WikiService, params.vault_id, (wiki, grant) => wiki.listRecent(grant, query)),
    ),
);
