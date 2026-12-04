import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires } from "./access.ts";
import { BadRequest, Conflict, Forbidden, NotFound, Validation } from "./errors.ts";
import { PageInfo, PageParamsQuery, pageOf } from "./pagination.ts";
import { IsoDateTime, SessionId, Uuid } from "./primitives.ts";
import { Proposal } from "./proposals.ts";
import { VaultIdParams } from "./vaults.ts";

export const FacetCount = Schema.Struct({
  value: Schema.String,
  count: Schema.Number,
});
export type FacetCount = typeof FacetCount.Type;

export const SourceDocumentSummary = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
  source_type: Schema.String,
  title: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published_date: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  genre: Schema.NullOr(Schema.String),
  precis: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  derived_extras: Schema.Record(Schema.String, Schema.Unknown),
  updated_at: Schema.NullOr(IsoDateTime),
});
export type SourceDocumentSummary = typeof SourceDocumentSummary.Type;

export const SourceDocumentFacets = Schema.Struct({
  source_types: Schema.Array(FacetCount),
});
export type SourceDocumentFacets = typeof SourceDocumentFacets.Type;

export const SourceDocumentPage = Schema.Struct({
  items: Schema.Array(SourceDocumentSummary),
  pagination: PageInfo,
  facets: SourceDocumentFacets,
});
export type SourceDocumentPage = typeof SourceDocumentPage.Type;

export const SourceQueryPage = pageOf(SourceDocumentSummary);
export type SourceQueryPage = typeof SourceQueryPage.Type;

export const SourceListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  source_type: Schema.optionalKey(Schema.String),
  search: Schema.optionalKey(Schema.String),
  tag: Schema.optionalKey(Schema.String),
});
export type SourceListQuery = typeof SourceListQuery.Type;

export const PartialDate = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/)),
);

export const SourceSort = Schema.Literals(["date", "date_desc", "title"]);
export type SourceSort = typeof SourceSort.Type;

export const SourceQuery = Schema.Struct({
  tags: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({ description: "Sources must have all of these tags" }),
  ),
  author: Schema.optionalKey(Schema.String.annotate({ description: "Part of the author's name" })),
  genre: Schema.optionalKey(Schema.String.annotate({ description: "The exact genre" })),
  date_from: Schema.optionalKey(
    PartialDate.annotate({
      description: "Published on or after this date: YYYY, YYYY-MM or YYYY-MM-DD",
    }),
  ),
  date_to: Schema.optionalKey(
    PartialDate.annotate({
      description: "Published on or before this date: YYYY, YYYY-MM or YYYY-MM-DD",
    }),
  ),
  fields: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.String).annotate({
      description:
        "The vault's own metadata fields, name to value. A text field must equal the value; a list field must contain it.",
    }),
  ),
  sort: Schema.optionalKey(
    SourceSort.annotate({ description: "date (oldest first, the default), date_desc or title" }),
  ),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  offset: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type SourceQuery = typeof SourceQuery.Type;

export const SourceDocument = Schema.Struct({
  kind: Schema.Literal("source"),
  id: Uuid,
  vault_id: Uuid,
  file_path: Schema.String,
  body_hash: Schema.String,
  source_type: Schema.String,
  etag: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  canonical_url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  provenance_session_id: Schema.NullOr(SessionId),
  provenance_exchange_id: Schema.NullOr(Schema.String),
  provenance_session_query: Schema.NullOr(Schema.String),
  provenance_source_doc_path: Schema.NullOr(Schema.String),
  provenance_source_anchor: Schema.NullOr(Schema.String),
  provenance_anchored_to: Schema.NullOr(Schema.String),
  provenance_anchored_section: Schema.NullOr(Schema.String),
  provenance_intent: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  precis: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published_date: Schema.NullOr(Schema.String),
  genre: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  derived_extras: Schema.Record(Schema.String, Schema.Unknown),
  created_at: Schema.NullOr(IsoDateTime),
  updated_at: Schema.NullOr(IsoDateTime),
});
export type SourceDocument = typeof SourceDocument.Type;

export const SourceIdParams = Schema.Struct({
  vault_id: Uuid,
  source_id: Uuid,
});
export type SourceIdParams = typeof SourceIdParams.Type;

export const SourcesApi = HttpApiGroup.make("sources")
  .add(
    HttpApiEndpoint.get("listSources", "/vaults/:vault_id/raw/sources", {
      params: VaultIdParams,
      query: SourceListQuery,
      success: SourceDocumentPage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("querySources", "/vaults/:vault_id/raw/sources/query", {
      params: VaultIdParams,
      payload: SourceQuery,
      success: SourceQueryPage,
      error: [BadRequest, Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.delete("deleteSource", "/vaults/:vault_id/raw/sources/:source_id", {
      params: SourceIdParams,
      success: HttpApiSchema.NoContent,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.post(
      "requestSourceDeletion",
      "/vaults/:vault_id/raw/sources/:source_id/deletion-request",
      {
        params: SourceIdParams,
        success: Proposal.pipe(HttpApiSchema.status("Created")),
        error: [BadRequest, Forbidden, NotFound, Conflict, Validation],
      },
    ).annotate(Requires, "change"),
  )
  .middleware(AuthMiddleware);
