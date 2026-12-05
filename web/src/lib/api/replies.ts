import {
  type ReplySnapshot,
  type CreateReplyRequest,
  type CreateReplyResponse,
  type Uuid,
} from "@great-minds/domain";

import { Effect, Stream } from "effect";

import { api, run, stream } from "./app";
import { inVault } from "./selected-vault";
import { followReply } from "@great-minds/client";

export function createReply(
  payload: CreateReplyRequest,
  signal?: AbortSignal,
): Promise<CreateReplyResponse> {
  return run(
    inVault((vault_id) => api.replies.createReply({ params: { vault_id }, payload })),
    { signal },
  );
}

export function retryReply(
  replyId: Uuid,
  nextReplyId: Uuid,
  signal?: AbortSignal,
): Promise<CreateReplyResponse> {
  return run(
    inVault((vault_id) =>
      api.replies.retryReply({
        params: { vault_id, reply_id: replyId },
        payload: { reply_id: nextReplyId },
      }),
    ),
    { signal },
  );
}

export function stopReply(replyId: Uuid, signal?: AbortSignal): Promise<void> {
  return run(
    inVault((vault_id) => api.replies.stopReply({ params: { vault_id, reply_id: replyId } })),
    { signal },
  );
}

export function streamReply(replyId: Uuid, signal?: AbortSignal): AsyncIterable<ReplySnapshot> {
  return stream(
    Stream.unwrap(inVault((vaultId) => Effect.succeed(followReply(api, vaultId, replyId)))),
    signal,
  );
}
