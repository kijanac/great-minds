import { HttpApiBuilder } from "effect/http-api";

import { RepliesService } from "../../conversations/replies.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const RepliesHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "replies",
  (handlers) =>
    handlers
      .handle("createReply", ({ params, payload }) =>
        asUser(RepliesService, (replies, userId) =>
          replies.create(userId, params.vault_id, payload),
        ),
      )
      .handle("retryReply", ({ params, payload }) =>
        asUser(RepliesService, (replies, userId) =>
          replies.retry(userId, params.vault_id, params.reply_id, payload.reply_id),
        ),
      )
      .handle("stopReply", ({ params }) =>
        asUser(RepliesService, (replies, userId) =>
          replies.stop(userId, params.vault_id, params.reply_id),
        ),
      )
      .handle("streamReply", ({ params }) =>
        asUser(RepliesService, (replies, userId) =>
          replies.stream(userId, params.vault_id, params.reply_id),
        ),
      ),
);
