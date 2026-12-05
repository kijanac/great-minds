import { HttpApiBuilder } from "effect/http-api";

import { RepliesService } from "../../conversations/replies.ts";
import { asMember, MountedGreatMindsApi } from "../handler.ts";

export const RepliesHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "replies",
  (handlers) =>
    handlers
      .handle("createReply", ({ params, payload }) =>
        asMember(RepliesService, params.vault_id, (replies, grant) =>
          replies.create(grant, payload),
        ),
      )
      .handle("retryReply", ({ params, payload }) =>
        asMember(RepliesService, params.vault_id, (replies, grant) =>
          replies.retry(grant, params.reply_id, payload.reply_id),
        ),
      )
      .handle("stopReply", ({ params }) =>
        asMember(RepliesService, params.vault_id, (replies, grant) =>
          replies.stop(grant, params.reply_id),
        ),
      )
      .handle("streamReply", ({ params }) =>
        asMember(RepliesService, params.vault_id, (replies, grant) =>
          replies.stream(grant, params.reply_id),
        ),
      ),
);
