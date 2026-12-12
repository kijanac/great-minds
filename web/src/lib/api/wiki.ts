import type {
  Uuid,
  WikiArticleOverview,
  WikiArticlePage,
  WikiListQuery,
} from "@great-minds/domain";

import { api } from "./app";

export type { WikiArticleOverview, WikiArticlePage };

export const fetchWikiArticles = (
  vaultId: Uuid,
  {
    limit,
    offset = 0,
    contains,
    tag,
    sort,
  }: Omit<WikiListQuery, "run" | "offset"> & { offset?: number },
) =>
  api.wiki.listWikiArticles({
    params: { vault_id: vaultId },
    query: {
      limit,
      offset,
      ...(contains === undefined ? {} : { contains }),
      ...(tag === undefined ? {} : { tag }),
      ...(sort === undefined ? {} : { sort }),
    },
  });

export const fetchWikiContents = (vaultId: Uuid) =>
  api.wiki.getWikiContents({ params: { vault_id: vaultId } });
