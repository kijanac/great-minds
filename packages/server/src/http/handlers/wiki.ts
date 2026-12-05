import { HttpApiBuilder } from "effect/http-api";

import { WikiService } from "../../library/wiki.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const WikiHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "wiki", (handlers) =>
  handlers
    .handle("listWikiArticles", ({ params, query }) =>
      asUser(WikiService, (wiki, userId) => wiki.listArticles(userId, params.vault_id, query)),
    )
    .handle("listRecentWikiArticles", ({ params, query }) =>
      asUser(WikiService, (wiki, userId) => wiki.listRecent(userId, params.vault_id, query)),
    ),
);
