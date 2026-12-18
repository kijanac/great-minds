import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { BadRequest, Forbidden, NotFound, ServiceUnavailable, Validation } from "./errors.ts";
import { SourceDocument, SourceIdParams } from "./sources.ts";
import { VaultIdParams } from "./vaults.ts";
import { LinkQuery, LinkedArticles, WikiArticle } from "./wiki.ts";

export const DocResponse = Schema.Struct({
  article: Schema.Union([SourceDocument, WikiArticle]),
  body: Schema.String,
  archived: Schema.Boolean,
  superseded_by: Schema.NullOr(Schema.String),
});
export type DocResponse = typeof DocResponse.Type;

export const DocumentPathQuery = Schema.Struct({
  path: Schema.String,
});
export type DocumentPathQuery = typeof DocumentPathQuery.Type;

const ChunkBoundary = Schema.NumberFromString.pipe(Schema.check(Schema.isInt()));

export const ChunkRangeQuery = Schema.Struct({
  path: Schema.String,
  start: ChunkBoundary,
  end: ChunkBoundary,
});
export type ChunkRangeQuery = typeof ChunkRangeQuery.Type;

export const SearchQuery = Schema.Struct({
  q: Schema.String.pipe(Schema.check(Schema.isMinLength(1), Schema.isMaxLength(2000))),
  path: Schema.optionalKey(Schema.String),
});
export type SearchQuery = typeof SearchQuery.Type;

export const SearchHit = Schema.Struct({
  path: Schema.String,
  chunk_index: Schema.Number,
  heading: Schema.String,
  text: Schema.String,
  score: Schema.Number,
});
export type SearchHit = typeof SearchHit.Type;

export const Chunk = Schema.Struct({
  path: Schema.String,
  chunk_index: Schema.Number,
  heading: Schema.String,
  body: Schema.String,
  content_hash: Schema.String,
});
export type Chunk = typeof Chunk.Type;

export const documentTitleBatchSize = 200;

export const DocumentTitle = Schema.Struct({
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  precis: Schema.NullOr(Schema.String),
});
export type DocumentTitle = typeof DocumentTitle.Type;

export const DocumentsApi = HttpApiGroup.make("documents")
  .add(
    HttpApiEndpoint.post("documentTitles", "/vaults/:vault_id/doc/titles", {
      params: VaultIdParams,
      payload: Schema.Struct({
        paths: Schema.Array(Schema.String).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(documentTitleBatchSize),
        ),
      }),
      success: Schema.Array(DocumentTitle),
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("resolveDocument", "/vaults/:vault_id/doc", {
      params: VaultIdParams,
      query: DocumentPathQuery,
      success: DocResponse,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("readSource", "/vaults/:vault_id/raw/sources/:source_id", {
      params: SourceIdParams,
      success: DocResponse,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("searchVault", "/vaults/:vault_id/search", {
      params: VaultIdParams,
      query: SearchQuery,
      success: Schema.Array(SearchHit),
      error: [Forbidden, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "read")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("readChunks", "/vaults/:vault_id/chunks", {
      params: VaultIdParams,
      query: ChunkRangeQuery,
      success: Schema.Array(Chunk),
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("readLinks", "/vaults/:vault_id/links", {
      params: VaultIdParams,
      query: LinkQuery,
      success: LinkedArticles,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
