import {
  type ReplySnapshot,
  type CreateReplyRequest,
  type CreateReplyResponse,
  type Uuid,
} from "@great-minds/domain";

import { api, run, stream } from "./app";
import { followReply } from "@great-minds/client";

export function createReply(
  vaultId: Uuid,
  payload: CreateReplyRequest,
  signal?: AbortSignal,
): Promise<CreateReplyResponse> {
  return run(api.replies.createReply({ params: { vault_id: vaultId }, payload }), { signal });
}

export function retryReply(
  vaultId: Uuid,
  replyId: Uuid,
  nextReplyId: Uuid,
  signal?: AbortSignal,
): Promise<CreateReplyResponse> {
  return run(
    api.replies.retryReply({
      params: { vault_id: vaultId, reply_id: replyId },
      payload: { reply_id: nextReplyId },
    }),
    { signal },
  );
}

export function stopReply(vaultId: Uuid, replyId: Uuid, signal?: AbortSignal): Promise<void> {
  return run(api.replies.stopReply({ params: { vault_id: vaultId, reply_id: replyId } }), {
    signal,
  });
}

export function streamReply(
  vaultId: Uuid,
  replyId: Uuid,
  signal?: AbortSignal,
): AsyncIterable<ReplySnapshot> {
  return stream(followReply(api, vaultId, replyId), signal);
}
