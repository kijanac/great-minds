import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires } from "./access.ts";
import { DocumentPathQuery } from "./documents.ts";
import { BadRequest, NotFound, Validation } from "./errors.ts";
import { SearchablePageQuery, pageOf } from "./pagination.ts";
import { IsoDateTime, Uuid } from "./primitives.ts";

export const ReferenceCreate = Schema.Struct({
  url: Schema.String,
});
export type ReferenceCreate = typeof ReferenceCreate.Type;

export const ReferencePromote = Schema.Struct({
  path: Schema.String,
});
export type ReferencePromote = typeof ReferencePromote.Type;

export const ReferenceUpdate = Schema.Struct({
  // null clears the title back to none.
  title: Schema.NullOr(Schema.String),
});
export type ReferenceUpdate = typeof ReferenceUpdate.Type;

export const ReferenceOverview = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
  title: Schema.NullOr(Schema.String),
  url: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.String),
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
});
export type ReferenceOverview = typeof ReferenceOverview.Type;

export const ReferenceDetail = ReferenceOverview;
export type ReferenceDetail = typeof ReferenceDetail.Type;

export const ReferencePage = pageOf(ReferenceOverview);
export type ReferencePage = typeof ReferencePage.Type;

export const ReferenceDocumentResponse = Schema.Struct({
  reference: ReferenceOverview,
  body: Schema.String,
});
export type ReferenceDocumentResponse = typeof ReferenceDocumentResponse.Type;

export const ReferenceIdParams = Schema.Struct({
  reference_id: Uuid,
});
export type ReferenceIdParams = typeof ReferenceIdParams.Type;

export const RefsApi = HttpApiGroup.make("refs")
  .add(
    HttpApiEndpoint.post("createReference", "/me/refs", {
      payload: ReferenceCreate,
      success: [ReferenceDetail.pipe(HttpApiSchema.status("Created")), ReferenceDetail],
      error: [BadRequest, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.get("listReferences", "/me/refs", {
      query: SearchablePageQuery,
      success: ReferencePage,
      error: [Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("resolveReference", "/me/refs/doc", {
      query: DocumentPathQuery,
      success: ReferenceDocumentResponse,
      error: [BadRequest, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.delete("deleteReference", "/me/refs/:reference_id", {
      params: ReferenceIdParams,
      success: HttpApiSchema.NoContent,
      error: [BadRequest, NotFound, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.patch("updateReference", "/me/refs/:reference_id", {
      params: ReferenceIdParams,
      payload: ReferenceUpdate,
      success: ReferenceDetail,
      error: [BadRequest, NotFound, Validation],
    }).annotate(Requires, "change"),
  )
  .middleware(AuthMiddleware);
