import {
  type AccountConversationPage,
  type OriginScope,
  type SessionExportRequest,
  type SessionOrigin,
  type SessionOverview,
  type SessionId,
  type Uuid,
} from "@great-minds/domain";

import { api, run } from "./app";
import { exportSession as exportSessionFile, withApiErrors } from "@great-minds/client";

export type { OriginScope, SessionOrigin };
export type SessionSummary = SessionOverview;

export type AccountConversation = AccountConversationPage["items"][number];

export function listAccountConversations(params: {
  limit: number;
  offset: number;
  search?: string;
}): Promise<AccountConversationPage> {
  return run(api.sessions.listAccountConversations({ query: params }));
}

export function generateSessionTitle(vaultId: Uuid, sessionId: SessionId) {
  return run(
    api.sessions.generateSessionTitle({ params: { vault_id: vaultId, session_id: sessionId } }),
  );
}

export function renameSession(vaultId: Uuid, sessionId: SessionId, title: string) {
  return run(
    api.sessions.renameSession({
      params: { vault_id: vaultId, session_id: sessionId },
      payload: { title },
    }),
  );
}

export function deleteConversation(sessionId: SessionId): Promise<void> {
  return run(api.sessions.deleteConversation({ params: { session_id: sessionId } }));
}

export const listSessionsByOrigin = (vaultId: Uuid, docPath: string) =>
  api.sessions.listSessionsByOrigin({
    params: { vault_id: vaultId },
    query: { doc_path: docPath },
  });

export function readSession(vaultId: Uuid, sessionId: SessionId) {
  return withApiErrors(
    api.sessions.readSession({ params: { vault_id: vaultId, session_id: sessionId } }),
  );
}

export function exportSession(vaultId: Uuid, sessionId: SessionId, payload: SessionExportRequest) {
  return withApiErrors(exportSessionFile(api, vaultId, sessionId, payload));
}

export const promoteExchange = (vaultId: Uuid, sessionId: SessionId, exchangeId: Uuid) =>
  api.sessions.promoteSessionExchange({
    params: { vault_id: vaultId, session_id: sessionId, exchange_id: exchangeId },
  });
