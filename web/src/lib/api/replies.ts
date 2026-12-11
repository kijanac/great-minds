import { followReply } from "@great-minds/client";
import type { CreateReplyRequest, Uuid } from "@great-minds/domain";

import { api } from "./app";

export const createReply = (vaultId: Uuid, payload: CreateReplyRequest) =>
  api.replies.createReply({ params: { vault_id: vaultId }, payload });

export const retryReply = (vaultId: Uuid, replyId: Uuid, nextReplyId: Uuid) =>
  api.replies.retryReply({
    params: { vault_id: vaultId, reply_id: replyId },
    payload: { reply_id: nextReplyId },
  });

export const stopReply = (vaultId: Uuid, replyId: Uuid) =>
  api.replies.stopReply({ params: { vault_id: vaultId, reply_id: replyId } });

export const streamReply = (vaultId: Uuid, replyId: Uuid) => followReply(api, vaultId, replyId);
