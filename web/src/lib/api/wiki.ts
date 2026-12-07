import type { WikiArticleOverview, WikiArticlePage, WikiContents } from "@great-minds/domain";

import { api, run } from "./app";
import { inVault } from "./selected-vault";

export type { WikiArticleOverview, WikiArticlePage };

export function fetchWikiArticles(params: {
  contains?: string;
  tag?: string;
  sort?: "title" | "linked";
  limit: number;
  offset?: number;
}): Promise<WikiArticlePage> {
  const query = {
    limit: params.limit,
    offset: params.offset ?? 0,
    ...(params.contains !== undefined ? { contains: params.contains } : {}),
    ...(params.tag !== undefined ? { tag: params.tag } : {}),
    ...(params.sort !== undefined ? { sort: params.sort } : {}),
  };
  return run(inVault((vault_id) => api.wiki.listWikiArticles({ params: { vault_id }, query })));
}

export function fetchWikiContents(): Promise<WikiContents> {
  return run(inVault((vault_id) => api.wiki.getWikiContents({ params: { vault_id } })));
}
