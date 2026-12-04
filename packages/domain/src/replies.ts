import { Effect, Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Sse from "effect/encoding/Sse";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { Citation } from "./citations.ts";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  ServiceUnavailable,
  Validation,
} from "./errors.ts";
import { IsoDateTime, SessionId, Uuid } from "./primitives.ts";
import { ReplySource } from "./research.ts";
import { OriginScope, SessionOrigin } from "./sessions.ts";
import { VaultIdParams } from "./vaults.ts";

export const ReplyStatus = Schema.Literals([
  "admitting",
  "running",
  "settling",
  "completed",
  "failed",
  "stopped",
]);
export type ReplyStatus = typeof ReplyStatus.Type;

export const isReplyPending = (
  status: ReplyStatus,
): status is "admitting" | "running" | "settling" =>
  status === "admitting" || status === "running" || status === "settling";

export const QueryMode = Schema.Literals(["query", "btw"]);
export type QueryMode = typeof QueryMode.Type;

const CreateReplySession = Schema.Struct({
  kind: Schema.Literal("new"),
  idempotency_key: Schema.String,
  origin: Schema.optionalKey(SessionOrigin),
});

export const CreateReplyRequest = Schema.Struct({
  question: Schema.String,
  origin_path: Schema.optionalKey(Schema.String),
  origin_scope: OriginScope.pipe(
    Schema.withDecodingDefaultTypeKey(Effect.succeed("vault" as const)),
  ),
  reply_id: Uuid,
  exchange_id: Uuid,
  inline: Schema.optionalKey(Schema.Boolean),
  session: Schema.Union([
    CreateReplySession,
    Schema.Struct({
      kind: Schema.Literal("existing"),
      id: SessionId,
    }),
  ]),
});
export type CreateReplyRequest = typeof CreateReplyRequest.Type;

export const CreateReplyResponse = Schema.Struct({
  reply_id: Uuid,
  session_id: SessionId,
});
export type CreateReplyResponse = typeof CreateReplyResponse.Type;

export const RetryReplyRequest = Schema.Struct({
  reply_id: Uuid,
});
export type RetryReplyRequest = typeof RetryReplyRequest.Type;

export const ReplySnapshot = Schema.Struct({
  reply_id: Uuid,
  session_id: SessionId,
  status: ReplyStatus,
  answer: Schema.String,
  citations: Schema.Array(Citation),
  sources: Schema.Array(ReplySource),
  error: Schema.NullOr(Schema.String),
  version: Schema.Number,
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
});
export type ReplySnapshot = typeof ReplySnapshot.Type;

export const ReplySseEvent = Sse.EventEncoded;
export type ReplySseEvent = typeof ReplySseEvent.Type;

export const RepliesApi = HttpApiGroup.make("replies")
  .add(
    HttpApiEndpoint.post("createReply", "/vaults/:vault_id/replies", {
      params: VaultIdParams,
      payload: CreateReplyRequest,
      success: CreateReplyResponse.pipe(HttpApiSchema.status(202)),
      error: [BadRequest, Conflict, Forbidden, NotFound, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "ask")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("retryReply", "/vaults/:vault_id/replies/:reply_id/retry", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      payload: RetryReplyRequest,
      success: CreateReplyResponse.pipe(HttpApiSchema.status(202)),
      error: [BadRequest, Conflict, Forbidden, NotFound, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "ask")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("stopReply", "/vaults/:vault_id/replies/:reply_id/stop", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "ask"),
    HttpApiEndpoint.get("streamReply", "/vaults/:vault_id/replies/:reply_id/stream", {
      params: {
        vault_id: Uuid,
        reply_id: Uuid,
      },
      success: HttpApiSchema.StreamSse({ events: ReplySseEvent }),
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
