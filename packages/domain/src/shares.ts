import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires } from "./access.ts";
import { Forbidden, NotFound, ServiceUnavailable, Validation } from "./errors.ts";
import { Passage } from "./passages.ts";
import { IsoDateTime, Uuid } from "./primitives.ts";
import { ThinkingSource } from "./research.ts";

export const ShareSubjectKind = Schema.Literals(["session", "reference"]);
export type ShareSubjectKind = typeof ShareSubjectKind.Type;

export const ShareCreate = Schema.Struct({
  subject_kind: ShareSubjectKind,
  subject_id: Uuid,
  include_annotations: Schema.optionalKey(Schema.Boolean),
});
export type ShareCreate = typeof ShareCreate.Type;

export const SharesQuery = Schema.Struct({
  subject_kind: Schema.optionalKey(ShareSubjectKind),
  subject_id: Schema.optionalKey(Uuid),
});
export type SharesQuery = typeof SharesQuery.Type;

export const ShareOverview = Schema.Struct({
  id: Uuid,
  token: Schema.String,
  subject_kind: ShareSubjectKind,
  subject_id: Uuid,
  created_by: Uuid,
  include_annotations: Schema.Boolean,
  created_at: IsoDateTime,
  revoked_at: Schema.NullOr(IsoDateTime),
});
export type ShareOverview = typeof ShareOverview.Type;

const SharedResearchSource = Schema.Struct({
  ...ThinkingSource.fields,
  document_id: Schema.Null,
  cited: Schema.optionalKey(Schema.Array(Schema.Int)),
});

const SharedTurn = Schema.Struct({
  query: Schema.String,
  answer: Schema.String,
  status: Schema.Literals(["completed", "stopped"]),
  sources: Schema.Array(SharedResearchSource),
  anchor: Schema.String,
  heading_ids: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  excerpt: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.Literal(true)),
});
export type SharedTurn = typeof SharedTurn.Type;

export const SharedSessionDetail = Schema.Struct({
  subject_kind: Schema.Literal("session"),
  title: Schema.String,
  markdown: Schema.String,
  created_at: IsoDateTime,
  reading: Schema.optionalKey(
    Schema.Struct({
      turns: Schema.NonEmptyArray(SharedTurn),
      notes_anchor: Schema.NullOr(Schema.String),
      requires_vault: Schema.Boolean,
    }),
  ),
});
export type SharedSessionDetail = typeof SharedSessionDetail.Type;

export const SharedAnnotationExchange = Schema.Struct({
  query: Schema.String,
  answer: Schema.String,
});

export const SharedAnnotation = Schema.Struct({
  passage: Passage,
  exchanges: Schema.Array(SharedAnnotationExchange),
  created_at: IsoDateTime,
});
export type SharedAnnotation = typeof SharedAnnotation.Type;

export const SharedReferenceDetail = Schema.Struct({
  subject_kind: Schema.Literal("reference"),
  title: Schema.NullOr(Schema.String),
  markdown: Schema.String,
  origin: Schema.NullOr(Schema.String),
  author: Schema.NullOr(Schema.String),
  published: Schema.NullOr(Schema.String),
  annotations: Schema.Array(SharedAnnotation),
  created_at: IsoDateTime,
});
export type SharedReferenceDetail = typeof SharedReferenceDetail.Type;

export const SharedShareDetail = Schema.Union([SharedSessionDetail, SharedReferenceDetail]);
export type SharedShareDetail = typeof SharedShareDetail.Type;

export const SharesApi = HttpApiGroup.make("shares")
  .add(
    HttpApiEndpoint.post("createShare", "/shares", {
      payload: ShareCreate,
      success: ShareOverview.pipe(HttpApiSchema.status("Created")),
      error: [Forbidden, NotFound, Validation, ServiceUnavailable],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("listShares", "/shares", {
      query: SharesQuery,
      success: Schema.Array(ShareOverview),
      error: [Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("deleteShare", "/shares/:share_id", {
      params: {
        share_id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Validation],
    }).annotate(Requires, "account"),
  )
  .middleware(AuthMiddleware)
  .add(
    HttpApiEndpoint.get("resolveShare", "/public/shares/:token", {
      params: {
        token: Schema.String,
      },
      success: SharedShareDetail,
      error: [NotFound, Validation, ServiceUnavailable],
    }),
  );
