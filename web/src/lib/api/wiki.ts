import type { Uuid, WikiArticleOverview, WikiArticlePage, WikiContents } from "@great-minds/domain";

import { api, run } from "./app";

export type { WikiArticleOverview, WikiArticlePage };

export function fetchWikiArticles(
  vaultId: Uuid,
  params: {
    contains?: string;
    tag?: string;
    sort?: "title" | "linked";
    limit: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<WikiArticlePage> {
  const query = {
    limit: params.limit,
    offset: params.offset ?? 0,
    ...(params.contains !== undefined ? { contains: params.contains } : {}),
    ...(params.tag !== undefined ? { tag: params.tag } : {}),
    ...(params.sort !== undefined ? { sort: params.sort } : {}),
  };
  return run(api.wiki.listWikiArticles({ params: { vault_id: vaultId }, query }), { signal });
}

export function fetchWikiContents(vaultId: Uuid, signal?: AbortSignal): Promise<WikiContents> {
  return run(api.wiki.getWikiContents({ params: { vault_id: vaultId } }), { signal });
}
