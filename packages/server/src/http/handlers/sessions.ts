import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { SessionExportsService } from "../../conversations/publication/service.ts";
import { SessionsService } from "../../conversations/sessions.ts";
import { asEditor, asMember, asUser, MountedGreatMindsApi } from "../handler.ts";

export const SessionsHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "sessions",
  (handlers) =>
    handlers
      .handle("promoteSessionExchange", ({ params }) =>
        asEditor(SessionsService, params.vault_id, (sessions, grant) =>
          sessions.promoteExchange(grant, params.session_id, params.exchange_id),
        ),
      )
      .handle("listAccountConversations", ({ query }) =>
        asUser(SessionsService, (sessions, userId) => sessions.listAccountSessions(userId, query)),
      )
      .handle("deleteConversation", ({ params }) =>
        asUser(SessionsService, (sessions, userId) =>
          sessions.deleteConversation(userId, params.session_id),
        ),
      )
      .handle("renameSession", ({ params, payload }) =>
        asMember(SessionsService, params.vault_id, (sessions, grant) =>
          sessions.renameSession(grant, params.session_id, payload.title),
        ),
      )
      .handle("generateSessionTitle", ({ params }) =>
        asMember(SessionsService, params.vault_id, (sessions, grant) =>
          sessions.generateSessionTitle(grant, params.session_id),
        ),
      )
      .handle("listSessions", ({ params, query }) =>
        asMember(SessionsService, params.vault_id, (sessions, grant) =>
          sessions.listSessions(grant, query),
        ),
      )
      .handle("listSessionsByOrigin", ({ params, query }) =>
        asMember(SessionsService, params.vault_id, (sessions, grant) =>
          sessions.listSessionsByOrigin(grant, query.doc_path),
        ),
      )
      .handle("readSession", ({ params }) =>
        asUser(SessionsService, (sessions, userId) =>
          sessions.readSession(userId, params.vault_id, params.session_id),
        ),
      )
      .handle("exportSession", ({ params, payload }) =>
        asUser(SessionExportsService, (exports, userId) =>
          exports.export(userId, params.vault_id, params.session_id, payload),
        ).pipe(
          Effect.map((file) =>
            HttpServerResponse.setHeaders(
              file.format === "pdf"
                ? HttpServerResponse.uint8Array(file.pdf, { contentType: "application/pdf" })
                : HttpServerResponse.text(file.markdown, { contentType: "text/markdown" }),
              {
                "Content-Disposition": `attachment; filename="${file.filename}"`,
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
              },
            ),
          ),
        ),
      ),
);
