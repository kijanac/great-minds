import type { WikiArticleOverview, WikiArticlePage } from "@great-minds/domain";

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

const ALL_PAGE = 200;

export async function fetchAllWikiArticles(): Promise<WikiArticleOverview[]> {
  const first = await fetchWikiArticles({ limit: ALL_PAGE });
  const offsets = Array.from(
    { length: Math.max(0, Math.ceil(first.pagination.total / ALL_PAGE) - 1) },
    (_, index) => (index + 1) * ALL_PAGE,
  );
  const rest = await Promise.all(
    offsets.map((offset) => fetchWikiArticles({ limit: ALL_PAGE, offset })),
  );
  return [first, ...rest].flatMap((page) => page.items);
}
