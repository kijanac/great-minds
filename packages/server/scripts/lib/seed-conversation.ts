import { AccountDatabase, replies } from "@great-minds/database";
import {
  composeAnchoredQuestion,
  CreateReplyRequest,
  type ThinkingSource,
  type Uuid,
} from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

import { ClockService } from "../../src/platform/clock.ts";
import {
  acceptedRequestFor,
  makeReplyAdmission,
} from "../../src/conversations/history/admission.ts";
import { makeReplySettlement } from "../../src/conversations/history/settlement.ts";
import { HistoryStore } from "../../src/conversations/history/store.ts";
import { promptContentHash } from "../../src/platform/crypto.ts";
import type { LlmMessage } from "../../src/platform/llm.ts";
import { RandomBytesService } from "../../src/platform/random.ts";
import { VaultAccessService } from "../../src/vaults/vault-access.ts";

export const seedConversationReply = (
  userId: Uuid,
  vaultId: Uuid,
  command: CreateReplyRequest,
  content: {
    readonly answer: string;
    readonly sources?: readonly ThinkingSource[];
    readonly messages?: readonly LlmMessage[];
  },
) =>
  Effect.gen(function* () {
    const db = yield* AccountDatabase;
    const histories = yield* HistoryStore;
    const clock = yield* ClockService;
    const random = yield* RandomBytesService;
    const access = yield* VaultAccessService;
    const admission = makeReplyAdmission(db, histories, clock, random, undefined);
    const settlement = makeReplySettlement(db, histories, clock);
    const response = yield* admission.accept(yield* access.requireMember(userId, vaultId), command);
    const rows = yield* db.query((d) =>
      d.select().from(replies).where(eq(replies.id, response.reply_id)),
    );
    const row = rows[0];
    if (row === undefined) throw new Error("Seeded reply disappeared");
    const accepted = yield* acceptedRequestFor(row);
    const origin =
      accepted.command.session.kind === "new" ? accepted.command.session.origin : undefined;
    const passage = origin?.passage ?? null;
    const question =
      passage === null ? command.question : composeAnchoredQuestion(passage, command.question);
    yield* settlement.begin(response.reply_id, {
      status: "completed",
      answer: content.answer,
      sources: content.sources ?? [],
      context_messages: content.messages ?? [
        { role: "user", content: question },
        { role: "assistant", content: content.answer },
      ],
      generation: {
        mode: accepted.mode,
        system_prompt_hash: {
          scheme: "gm-prompt-v1",
          value: promptContentHash(
            "Synthetic verification fixture; no language model was invoked.",
          ),
        },
        requested_model: "fixture/static",
      },
    });
    yield* settlement.publish(response.reply_id);
    return response;
  });

export type ConversationSeedServices = Effect.Services<ReturnType<typeof seedConversationReply>>;
