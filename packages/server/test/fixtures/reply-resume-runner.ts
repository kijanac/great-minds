import { appendFile } from "node:fs/promises";

import { replies } from "@great-minds/database";
import { testDb } from "./test-db.ts";
import { Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect, Layer, Schema, Stream } from "effect";

import { makeAppLayer } from "../../src/app-layer.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";
import type { HistoryStoreShape } from "../../src/conversations/history/store.ts";
import { LanguageModel, type StreamChatInput } from "../../src/platform/llm.ts";
import { ParallelSearchService } from "../../src/platform/parallel.ts";
import { RepliesService, ReplyWorkflow } from "../../src/conversations/replies.ts";
import { storageBackendError } from "../../src/platform/storage/object-store.ts";
import { finishPart, tokenPart, toolCallPart } from "../query-stubs.ts";
import { VaultAccessService } from "../../src/vaults/vault-access.ts";

const mode = Schema.decodeUnknownSync(
  Schema.Literals([
    "pause",
    "resume",
    "save-result",
    "fail-result",
    "resume-result",
    "save-admission",
    "resume-admission",
  ]),
)(process.argv[2]);
const replyId = Schema.decodeUnknownSync(Uuid)(process.argv[3]);
const markerPath = Schema.decodeUnknownSync(Schema.NonEmptyString)(process.argv[4]);
Schema.decodeUnknownSync(Schema.NonEmptyString)(process.env.DATA_DIR);

let modelCalls = 0;
const LanguageLive = Layer.succeed(LanguageModel, {
  streamChat: (_input: StreamChatInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        modelCalls += 1;
        yield* Effect.promise(() => appendFile(markerPath, `model:${mode}\n`, "utf8"));
        console.log(`REPLY provider called mode=${mode}`);
        if (mode === "resume" || mode === "resume-result" || mode === "save-admission")
          return yield* Effect.die(
            new Error("Provider call must not be repeated or precede admission"),
          );
        const searchesFirst = mode === "save-result" || mode === "fail-result";
        if (searchesFirst && modelCalls === 1)
          return Stream.make(
            toolCallPart(0, "durable-search", "web_search", {
              objective: "Find facts for the durability lookup.",
              queries: ["durability lookup"],
            }),
            finishPart("tool_calls", undefined, { cost: 0 }),
          );
        if (modelCalls === (searchesFirst ? 2 : 1))
          return Stream.make(
            toolCallPart(0, "end-research", "answer", {}),
            finishPart("tool_calls", undefined, { cost: 0 }),
          );
        if (mode === "pause")
          return Stream.make(tokenPart("partial")).pipe(Stream.concat(Stream.never));
        return Stream.make(tokenPart("Saved once."), finishPart("stop", undefined, { cost: 0 }));
      }),
    ),
  complete: () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => appendFile(markerPath, `complete:${mode}\n`, "utf8"));
      return yield* Effect.die(new Error("complete unexpectedly called"));
    }),
});

const SearchLive = Layer.succeed(ParallelSearchService, {
  hasApiKey: true,
  search: () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => appendFile(markerPath, `tool:${mode}\n`, "utf8"));
      if (mode !== "save-result" && mode !== "fail-result")
        return yield* Effect.die(new Error("Tool must not be repeated"));
      return [];
    }),
});

const decorateHistory = (histories: HistoryStoreShape): HistoryStoreShape => ({
  ...histories,
  commit: (address, writes, receipt) =>
    Effect.gen(function* () {
      if (mode === "save-result" && writes.some((write) => write.type === "settlement")) {
        console.log("REPLY settlement waiting");
        return yield* Effect.never;
      }
      if (mode === "fail-result" && writes.some((write) => write.type === "settlement")) {
        return yield* Effect.fail(
          storageBackendError(
            "write",
            address.session_id,
            new Error("Injected publication outage"),
          ),
        );
      }
      const committed = yield* histories.commit(address, writes, receipt);
      if (mode === "save-admission") {
        console.log("REPLY admission saved");
        return yield* Effect.never;
      }
      return committed;
    }),
});

const MainLive = makeAppLayer({
  workflowEngine: TestWorkflowEngineLive,
  languageModel: LanguageLive,
  parallelSearch: SearchLive,
  decorateHistory,
});
const pollReply = (predicate: (row: typeof replies.$inferSelect) => boolean) =>
  Effect.gen(function* () {
    const db = yield* testDb;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      const rows = yield* db.account.query((d) =>
        d.select().from(replies).where(eq(replies.id, replyId)).limit(1),
      );
      const row = rows[0];
      if (row !== undefined && predicate(row)) return row;
      yield* Effect.sleep("25 millis");
    }
    throw new Error(`reply ${replyId} did not reach the expected state`);
  });

const program = Effect.gen(function* () {
  const service = yield* RepliesService;
  if (mode === "save-admission") yield* service.prepareStep(replyId);
  if (mode === "resume-result") {
    const row = yield* pollReply(() => true);
    const access = yield* VaultAccessService;
    yield* service.stop(yield* access.requireMember(row.userId, row.vaultId), replyId);
    yield* service.prepareStep(replyId);
    yield* service.modelStep(replyId, row.generationCursor);
    yield* service.toolStep(replyId, row.generationCursor);
  }
  yield* service.reconcileOnce();
  if (mode === "pause") {
    const row = yield* pollReply(
      (candidate) =>
        candidate.dispatchedAt !== null &&
        candidate.activeGenerationStep !== null &&
        candidate.answer === "partial",
    );
    console.log(`REPLY active cursor=${row.generationCursor}`);
    return yield* Effect.never;
  }
  if (mode === "save-result") return yield* Effect.never;
  if (mode === "fail-result") {
    yield* ReplyWorkflow.execute({ replyId });
    console.log("REPLY workflow complete while settling");
    return yield* Effect.never;
  }
  const row = yield* pollReply(
    (candidate) =>
      candidate.status === "completed" ||
      candidate.status === "stopped" ||
      candidate.status === "failed",
  );
  yield* ReplyWorkflow.execute({ replyId });
  console.log(`REPLY terminal status=${row.status} cursor=${row.generationCursor}`);
});

await Effect.runPromise(program.pipe(Effect.provide(MainLive)));
