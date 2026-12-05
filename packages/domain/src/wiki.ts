import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AuthMiddleware, Requires } from "./access.ts";
import { Forbidden, Validation } from "./errors.ts";
import { PageParamsQuery, pageOf } from "./pagination.ts";
import { IsoDateTime, Uuid } from "./primitives.ts";
import { VaultIdParams } from "./vaults.ts";

export const WikiArticleOverview = Schema.Struct({
  file_path: Schema.String,
  title: Schema.String,
  precis: Schema.String,
  updated_at: Schema.NullOr(IsoDateTime),
  slug: Schema.String,
});
export type WikiArticleOverview = typeof WikiArticleOverview.Type;

export const WikiArticlePage = pageOf(WikiArticleOverview);
export type WikiArticlePage = typeof WikiArticlePage.Type;

export const WikiContents = Schema.Struct({
  articles: Schema.Array(WikiArticleOverview),
  start_here: Schema.Array(WikiArticleOverview),
});
export type WikiContents = typeof WikiContents.Type;

export const WikiListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  run: Schema.optionalKey(Uuid),
  contains: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
  sort: Schema.optionalKey(Schema.Literals(["title", "linked"])),
});
export type WikiListQuery = typeof WikiListQuery.Type;

export const WikiArticle = Schema.Struct({
  kind: Schema.Literal("wiki"),
  id: Uuid,
  vault_id: Uuid,
  topic_id: Uuid,
  file_path: Schema.String,
  body_hash: Schema.String,
  title: Schema.String,
  precis: Schema.String,
  tags: Schema.Array(Schema.String),
  created_at: Schema.NullOr(IsoDateTime),
  updated_at: Schema.NullOr(IsoDateTime),
  slug: Schema.String,
});
export type WikiArticle = typeof WikiArticle.Type;

export const LinkQuery = Schema.Struct({
  path: Schema.String,
});
export type LinkQuery = typeof LinkQuery.Type;

export const LinkedArticles = Schema.Struct({
  outgoing: Schema.Array(WikiArticleOverview),
  incoming: Schema.Array(WikiArticleOverview),
  related: Schema.Array(WikiArticleOverview),
});
export type LinkedArticles = typeof LinkedArticles.Type;

export const WikiApi = HttpApiGroup.make("wiki")
  .add(
    HttpApiEndpoint.get("listWikiArticles", "/vaults/:vault_id/wiki", {
      params: VaultIdParams,
      query: WikiListQuery,
      success: WikiArticlePage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("getWikiContents", "/vaults/:vault_id/wiki/contents", {
      params: VaultIdParams,
      success: WikiContents,
      error: [Forbidden],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("listRecentWikiArticles", "/vaults/:vault_id/wiki/recent", {
      params: VaultIdParams,
      query: PageParamsQuery,
      success: WikiArticlePage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
