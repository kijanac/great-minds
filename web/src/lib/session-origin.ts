import { sessionLabel, type SessionId, type SessionOrigin, type Uuid } from "@great-minds/domain";

import { displayTitle } from "#lib/utils.ts";
import { vaultHref } from "#lib/vault-selection.ts";

export const sessionOriginLabel = (origin: SessionOrigin, title: string | null) =>
  origin.kind === "document"
    ? displayTitle(origin.doc_path, title)
    : sessionLabel({ title: null, query: title ?? "an earlier conversation" });

export const sessionOriginHref = (
  origin: SessionOrigin,
  conversationId: SessionId,
  vaultId: Uuid | null,
): string => {
  const path =
    origin.kind === "answer"
      ? `/sessions/${origin.session_id}`
      : `${origin.origin_scope === "personal" ? "/refs/" : "/doc/"}${origin.doc_path}`;
  const href = origin.passage ? `${path}?thread=${encodeURIComponent(conversationId)}` : path;
  return origin.kind === "document" && origin.origin_scope === "personal"
    ? href
    : vaultHref(href, vaultId);
};
