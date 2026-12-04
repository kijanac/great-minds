import { Schema } from "effect";

import { Uuid } from "./primitives.ts";

const ChunkIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const ChunkRange = Schema.Struct({ start: ChunkIndex, end: ChunkIndex }).pipe(
  Schema.check(Schema.makeFilter((range) => range.end >= range.start)),
);
export type ChunkRange = typeof ChunkRange.Type;

export const SearchScope = Schema.Literals(["kb", "web"]);
export type SearchScope = typeof SearchScope.Type;

export const SourceHit = Schema.Struct({
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  chunks: Schema.Array(Schema.Int),
});
export type SourceHit = typeof SourceHit.Type;

export const ThinkingSource = Schema.Struct({
  label: Schema.String,
  type: Schema.Literals(["article", "raw", "search", "query", "links"]),
  document_id: Schema.NullOr(Uuid),
  title: Schema.NullOr(Schema.String),
  scope: Schema.NullOr(SearchScope),
  path: Schema.NullOr(Schema.String),
  thinking: Schema.NullOr(Schema.String),
  ranges: Schema.optionalKey(Schema.Array(ChunkRange)),
  full: Schema.optionalKey(Schema.Boolean),
  outline: Schema.optionalKey(Schema.Boolean),
  chunks: Schema.optionalKey(Schema.Int),
  results: Schema.optionalKey(Schema.Int),
  hits: Schema.optionalKey(Schema.Array(SourceHit)),
  round: Schema.optionalKey(Schema.Int),
});
export type ThinkingSource = typeof ThinkingSource.Type;

export const QuerySourceArticle = Schema.Struct({
  type: Schema.Literals(["article", "raw"]),
  document_id: Schema.NullOr(Uuid),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  start: Schema.optionalKey(Schema.Number),
  end: Schema.optionalKey(Schema.Number),
  full: Schema.optionalKey(Schema.Boolean),
  outline: Schema.optionalKey(Schema.Boolean),
  chunks: Schema.optionalKey(Schema.Int),
});
export type QuerySourceArticle = typeof QuerySourceArticle.Type;

export const QuerySourceSearch = Schema.Struct({
  type: Schema.Literal("search"),
  query: Schema.String,
  scope: SearchScope,
  // Set when the search was scoped to a single document.
  path: Schema.optionalKey(Schema.String),
  title: Schema.NullOr(Schema.String),
  results: Schema.optionalKey(Schema.Int),
  hits: Schema.optionalKey(Schema.Array(SourceHit)),
});
export type QuerySourceSearch = typeof QuerySourceSearch.Type;

export const QuerySourceQuery = Schema.Struct({
  type: Schema.Literal("query"),
  filters: Schema.Record(Schema.String, Schema.Unknown),
  results: Schema.optionalKey(Schema.Int),
});
export type QuerySourceQuery = typeof QuerySourceQuery.Type;

export const QuerySourceLinks = Schema.Struct({
  type: Schema.Literal("links"),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  results: Schema.optionalKey(Schema.Int),
});
export type QuerySourceLinks = typeof QuerySourceLinks.Type;

export const QuerySourceData = Schema.Union([
  QuerySourceArticle,
  QuerySourceSearch,
  QuerySourceQuery,
  QuerySourceLinks,
]);
export type QuerySourceData = typeof QuerySourceData.Type;

export const ReplySource = Schema.Struct({
  ...ThinkingSource.fields,
  pending: Schema.optionalKey(Schema.Boolean),
});
export type ReplySource = typeof ReplySource.Type;
