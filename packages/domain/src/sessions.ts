import { Effect, Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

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
import { PageParamsQuery, SearchablePageQuery, pageOf } from "./pagination.ts";
import { Passage } from "./passages.ts";
import { IsoDateTime, SessionId, Uuid } from "./primitives.ts";
import { ThinkingSource } from "./research.ts";
import { VaultIdParams } from "./vaults.ts";

export const OriginScope = Schema.Literals(["vault", "personal"]);
export type OriginScope = typeof OriginScope.Type;

export const DocumentSessionOrigin = Schema.Struct({
  kind: Schema.Literal("document"),
  doc_path: Schema.String,
  origin_scope: OriginScope.pipe(
    Schema.withDecodingDefaultTypeKey(Effect.succeed("vault" as const)),
  ),
  passage: Schema.NullOr(Passage),
});
export const AnswerSessionOrigin = Schema.Struct({
  kind: Schema.Literal("answer"),
  session_id: SessionId,
  exchange_id: Uuid,
  passage: Passage,
});
export const SessionOrigin = Schema.Union([DocumentSessionOrigin, AnswerSessionOrigin]);
export type SessionOrigin = typeof SessionOrigin.Type;

export const composeAnchoredQuestion = (passage: Passage, question: string): string =>
  [
    ...(passage.context.length > 0 ? [`Passage:\n> ${passage.context}`] : []),
    ...(passage.quote === passage.context ? [] : [`Highlighted: "${passage.quote}"`]),
    question,
  ].join("\n\n");

export const SessionActivity = Schema.Struct({
  reply_id: Uuid,
  status: Schema.Literals(["admitting", "running", "settling"]),
});
export type SessionActivity = typeof SessionActivity.Type;

export const SessionExchange = Schema.Struct({
  exchange_id: Uuid,
  reply_id: Uuid,
  version: Schema.NullOr(Schema.Number),
  status: Schema.Literals(["running", "completed", "stopped", "failed"]),
  error: Schema.NullOr(Schema.String),
  query: Schema.String,
  sources: Schema.Array(ThinkingSource),
  answer: Schema.String,
  citations: Schema.Array(Citation),
  ts: Schema.NullOr(IsoDateTime),
});
export type SessionExchange = typeof SessionExchange.Type;

export const sessionTitleLimit = 120;
export const SessionTitle = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(sessionTitleLimit),
  Schema.isPattern(/^[^\r\n\u2028\u2029]+$/),
);
const TitleResponse = Schema.Struct({ title: SessionTitle });

export const SessionOverview = Schema.Struct({
  id: SessionId,
  title: Schema.NullOr(SessionTitle),
  query: Schema.String,
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
  user_id: Uuid,
  origin: Schema.NullOr(SessionOrigin),
  // Resolved at read time from the origin document's current title; never
  // stored on the session row (titles change). Null when unresolvable.
  origin_title: Schema.NullOr(Schema.String),
});
export type SessionOverview = typeof SessionOverview.Type;

export const sessionLabel = ({ title, query }: Pick<SessionOverview, "title" | "query">) => {
  if (title) return title;
  const opening = query.trim().replace(/\s+/gu, " ");
  if (opening.length <= sessionTitleLimit) return opening || "Conversation";
  const prefix = opening.slice(0, sessionTitleLimit - 1);
  const space = prefix.lastIndexOf(" ");
  return `${space > 0 ? prefix.slice(0, space) : prefix.replace(/[\uD800-\uDBFF]$/u, "")}…`;
};

export const SessionPage = pageOf(SessionOverview);
export type SessionPage = typeof SessionPage.Type;

export const AccountConversationPage = pageOf(
  Schema.Struct({
    ...SessionOverview.fields,
    vault_id: Uuid,
    vault_name: Schema.NullOr(Schema.String),
    answer_excerpt: Schema.NullOr(Schema.String),
  }),
);
export type AccountConversationPage = typeof AccountConversationPage.Type;

export const SessionContent = Schema.Struct({
  exchanges: Schema.Array(SessionExchange),
  activity: Schema.NullOr(SessionActivity),
});
export type SessionContent = typeof SessionContent.Type;

const AvailableSession = Schema.Struct({
  availability: Schema.Literal("available"),
  session: SessionOverview,
  ...SessionContent.fields,
});

export const SessionDetail = Schema.Union([
  AvailableSession,
  Schema.Struct({
    availability: Schema.Literal("unavailable"),
    session: SessionOverview,
    detail: Schema.String,
  }),
]);
export type SessionDetail = typeof SessionDetail.Type;

export const SessionResponse = Schema.Struct({
  ...AvailableSession.fields,
  threads: Schema.Array(SessionDetail),
});
export type SessionResponse = typeof SessionResponse.Type;

export const OriginSessionsQuery = Schema.Struct({
  doc_path: Schema.String,
});

export const SessionMarkdown = Schema.String.pipe(
  HttpApiSchema.asText({ contentType: "text/markdown" }),
);

export const PublicationPaper = Schema.Literals(["a4", "us-letter"]);
export type PublicationPaper = typeof PublicationPaper.Type;

export const SessionExportMessage = Schema.Struct({
  session_id: SessionId,
  exchange_id: Uuid,
  role: Schema.Literals(["user", "assistant"]),
});
export type SessionExportMessage = typeof SessionExportMessage.Type;

export const SessionExportSelection = Schema.Struct({
  messages: Schema.optional(Schema.NonEmptyArray(SessionExportMessage)),
});
export type SessionExportSelection = typeof SessionExportSelection.Type;

export const SessionExportFormat = Schema.Literals(["pdf", "markdown"]);
export type SessionExportFormat = typeof SessionExportFormat.Type;

export const SessionExportRequest = Schema.Struct({
  ...SessionExportSelection.fields,
  format: SessionExportFormat,
  paper: Schema.optionalKey(PublicationPaper),
});
export type SessionExportRequest = typeof SessionExportRequest.Type;

export const SessionPdf = Schema.Uint8Array.pipe(
  HttpApiSchema.asUint8Array({ contentType: "application/pdf" }),
);

export const PromoteExchangeResponse = Schema.Struct({
  mode: Schema.Literals(["ingested", "proposed"]),
  path: Schema.String,
  title: Schema.NullOr(Schema.String),
  document_id: Schema.NullOr(Uuid),
  proposal_id: Schema.NullOr(Uuid),
});
export type PromoteExchangeResponse = typeof PromoteExchangeResponse.Type;

export const SessionsApi = HttpApiGroup.make("sessions")
  .add(
    HttpApiEndpoint.post(
      "promoteSessionExchange",
      "/vaults/:vault_id/sessions/:session_id/exchanges/:exchange_id/promote",
      {
        params: {
          vault_id: Uuid,
          session_id: SessionId,
          exchange_id: Uuid,
        },
        success: PromoteExchangeResponse.pipe(HttpApiSchema.status("Created")),
        error: [BadRequest, Forbidden, NotFound, Conflict, ServiceUnavailable, Validation],
      },
    )
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("listAccountConversations", "/me/conversations", {
      query: SearchablePageQuery,
      success: AccountConversationPage,
      error: [Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.delete("deleteConversation", "/me/conversations/:session_id", {
      params: { session_id: SessionId },
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Conflict, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.patch("renameSession", "/vaults/:vault_id/sessions/:session_id", {
      params: { vault_id: Uuid, session_id: SessionId },
      payload: TitleResponse,
      success: TitleResponse,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.post("generateSessionTitle", "/vaults/:vault_id/sessions/:session_id/title", {
      params: { vault_id: Uuid, session_id: SessionId },
      success: TitleResponse,
      error: [Forbidden, NotFound, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "ask")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("listSessions", "/vaults/:vault_id/sessions", {
      params: VaultIdParams,
      query: PageParamsQuery,
      success: SessionPage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("listSessionsByOrigin", "/vaults/:vault_id/sessions/by-origin", {
      params: VaultIdParams,
      query: OriginSessionsQuery,
      success: Schema.Array(SessionDetail),
      error: [Forbidden, NotFound, Validation, ServiceUnavailable],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("readSession", "/vaults/:vault_id/sessions/:session_id", {
      params: {
        vault_id: Uuid,
        session_id: SessionId,
      },
      success: SessionResponse,
      error: [Forbidden, NotFound, Validation, ServiceUnavailable],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("exportSession", "/vaults/:vault_id/sessions/:session_id/export", {
      params: { vault_id: Uuid, session_id: SessionId },
      payload: SessionExportRequest,
      success: [SessionMarkdown, SessionPdf],
      error: [Forbidden, NotFound, Validation, Conflict, ServiceUnavailable],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
