import { replies, vaultMemberships } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { CreateReplyRequest, Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Deferred, Effect, Layer, Schema, Stream } from "effect";
import { describe, expect, it, vi } from "vitest";
import { ParallelSearchService } from "../src/platform/parallel.ts";
import { RepliesService } from "../src/conversations/replies.ts";
import { ReplySettlement } from "../src/conversations/history/settlement.ts";
import { completion } from "./fixtures/conversation-history.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { authHeaders, mcpKey } from "./fixtures/web-session.ts";
import {
  answerRound,
  finishPart,
  makeScriptedLanguageModel,
  tokenPart,
  toolCallPart,
} from "./query-stubs.ts";
import {
  uuid,
  id,
  currentState,
  memberGrant,
  acceptReply,
  runDb,
  writeVaultFile,
  issueToken,
  insertUser,
  startHarness,
  api,
  apiWithToken,
  replySnapshots,
  runReply,
  tailReply,
  readSessionEvents,
  getWithToken,
  repliesPath,
  lengthCue,
  useQuery,
} from "./fixtures/query.ts";

describe("stopping a reply", () => {
  useQuery();

  it("persists a stop before preparation without starting a model request", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });
    const replyId = uuid(crypto.randomUUID());
    const exchangeId = uuid(crypto.randomUUID());
    const sessionId = await runDb(
      Effect.gen(function* () {
        const response = yield* acceptReply(
          id.alice,
          id.vault,
          Schema.decodeUnknownSync(CreateReplyRequest)({
            reply_id: replyId,
            exchange_id: exchangeId,
            question: "Stop before work starts",
            session: { kind: "new", idempotency_key: crypto.randomUUID() },
          }),
        );
        return response.session_id;
      }),
    );
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, currentState().token),
    );
    expect(
      (await mcp.call("stop_reply", { vault_id: id.vault, reply_id: replyId })).result,
    ).toMatchObject({ structuredContent: { reply_id: replyId } });
    await runDb(
      Effect.gen(function* () {
        const service = yield* RepliesService;
        expect(yield* service.prepareStep(replyId)).toMatchObject({ outcome: "stopped" });
        yield* service.finalizeStep(replyId, { outcome: "stopped" });
      }),
    );
    expect(replySnapshots((await tailReply(replyId)).text).at(-1)).toMatchObject({
      status: "stopped",
      answer: "",
      error: null,
    });
    expect((await readSessionEvents(sessionId)).at(-1)).toMatchObject({
      outcome: { status: "stopped" },
      context_messages: [{ role: "user", content: "Stop before work starts" }],
    });
    expect(language.streamCalls).toHaveLength(0);
  });

  it.each(["Partial answer.", ""])(
    "stops a pending model response with %j, saves it, and follows up in the same conversation",
    async (answer) => {
      let released = false;
      const language = makeScriptedLanguageModel({
        streams: [
          answerRound(),
          {
            kind: "stream",
            stream: Stream.fromIterable(answer ? [tokenPart(answer)] : []).pipe(
              Stream.concat(Stream.never),
              Stream.ensuring(Effect.sync(() => (released = true))),
            ),
          },
          answerRound(),
          { kind: "parts", parts: [tokenPart("A follow-up answer."), finishPart("stop")] },
        ],
      });
      await startHarness({ language });
      const created = await api(repliesPath, {
        exchange_id: crypto.randomUUID(),
        question: "A question to stop",
        session: { kind: "new", idempotency_key: crypto.randomUUID() },
      });
      const ids = JSON.parse(created.text) as { reply_id: string; session_id: string };
      await vi.waitFor(
        async () => {
          const rows = await runDb(
            Effect.flatMap(testDb, (db) =>
              db.account.query((d) =>
                d
                  .select()
                  .from(replies)
                  .where(eq(replies.id, uuid(ids.reply_id))),
              ),
            ),
          );
          expect(rows[0].answer).toBe(answer);
          expect(language.streamCalls).toHaveLength(2);
        },
        { timeout: 10_000 },
      );
      const stopped = await api(`${repliesPath}/${ids.reply_id}/stop`, {});
      expect(stopped.response.status).toBe(204);
      const tail = await tailReply(ids.reply_id);
      expect(replySnapshots(tail.text).at(-1)).toMatchObject({
        status: "stopped",
        answer,
        error: null,
      });
      await vi.waitFor(() => expect(released).toBe(true));
      expect((await api(`${repliesPath}/${ids.reply_id}/stop`, {})).response.status).toBe(204);
      const nodes = (await readSessionEvents(ids.session_id)).filter(
        (event) => event.type === "settlement",
      );
      expect(nodes).toHaveLength(1);
      expect(nodes.at(-1)).toMatchObject({ outcome: { status: "stopped" }, answer });
      const reloaded = await getWithToken(`/vaults/${id.vault}/sessions/${ids.session_id}`);
      expect(await reloaded.json()).toMatchObject({
        exchanges: expect.arrayContaining([expect.objectContaining({ answer, status: "stopped" })]),
      });
      const followUp = await runReply({
        question: "Continue from there",
        session: { kind: "existing", id: ids.session_id },
      });
      expect(followUp.snapshots.at(-1)?.status).toBe("completed");
      expect(language.streamCalls).toHaveLength(4);
      expect(language.streamCalls[2].messages).toEqual(
        expect.arrayContaining([
          { role: "user", content: lengthCue("A question to stop") },
          ...(answer ? [{ role: "assistant", content: answer }] : []),
          { role: "user", content: lengthCue("Continue from there") },
        ]),
      );
      expect(
        (await readSessionEvents(ids.session_id))
          .filter((event) => event.type === "attempt")
          .at(-1),
      ).toMatchObject({ parent_reply_id: ids.reply_id });
    },
  );

  it.each(["search", "extraction"])(
    "stops active web %s and preserves a valid transcript for the next model call",
    async (stage) => {
      let toolStarted = false;
      let toolStopped = false;
      const pending = Effect.sync(() => {
        toolStarted = true;
      }).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            toolStopped = true;
          }),
        ),
      );
      const language = makeScriptedLanguageModel({
        streams: [
          {
            kind: "parts",
            parts: [
              tokenPart("Looking for sources."),
              toolCallPart(0, "read-first", "read_document", { path: "wiki/alpha.md" }),
              toolCallPart(1, "search-pending", "web_search", {
                objective: "Find facts about capital.",
                queries: ["capital"],
              }),
              finishPart("tool_calls"),
            ],
          },
          answerRound(),
          { kind: "parts", parts: [tokenPart("Continuing after the stop."), finishPart("stop")] },
        ],
        completions: [pending],
      });
      await startHarness({
        language,
        parallelLayer: Layer.succeed(ParallelSearchService, {
          hasApiKey: true,
          search: () =>
            stage === "search"
              ? pending
              : Effect.succeed([
                  {
                    title: "External result",
                    url: "https://example.test/result",
                    publishDate: null,
                    excerpts: ["A fact about capital."],
                  },
                ]),
        }),
      });
      await writeVaultFile(id.vault, "config.yaml", "name: Query Vault\nweb_search: true\n");
      const created = await api(repliesPath, {
        exchange_id: crypto.randomUUID(),
        question: "Research capital",
        session: { kind: "new", idempotency_key: crypto.randomUUID() },
      });
      const ids = JSON.parse(created.text) as { reply_id: string; session_id: string };
      await vi.waitFor(() => expect(toolStarted).toBe(true), { timeout: 10_000 });
      expect((await api(`${repliesPath}/${ids.reply_id}/stop`, {})).response.status).toBe(204);
      expect(replySnapshots((await tailReply(ids.reply_id)).text).at(-1)).toMatchObject({
        status: "stopped",
      });
      expect(toolStopped).toBe(true);
      expect(language.completeCalls).toHaveLength(stage === "extraction" ? 1 : 0);
      const node = (await readSessionEvents(ids.session_id))
        .filter((event) => event.type === "settlement")
        .at(-1)!;
      expect(node.sources).toEqual(
        expect.not.arrayContaining([expect.objectContaining({ pending: true })]),
      );
      expect(node.context_messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: "tool",
            tool_call_id: "read-first",
            content: expect.stringContaining("Alpha article body"),
          }),
          {
            role: "tool",
            tool_call_id: "search-pending",
            content: "Tool call cancelled because the user stopped the response.",
          },
        ]),
      );
      const followUp = await runReply({
        question: "Use what you have",
        session: { kind: "existing", id: ids.session_id },
      });
      expect(followUp.snapshots.at(-1)?.status).toBe("completed");
      expect(language.streamCalls).toHaveLength(3);
      expect(language.streamCalls[2].messages).toEqual(
        expect.arrayContaining([...node.context_messages!]),
      );
    },
  );

  it("stops a reply in flight when its vault is deleted and keeps what was saved for its owner", async () => {
    let released = false;
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "stream",
          stream: Stream.fromIterable([tokenPart("Partial answer.")]).pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(Effect.sync(() => (released = true))),
          ),
        },
      ],
    });
    await startHarness({ language });
    const created = await api(repliesPath, {
      exchange_id: crypto.randomUUID(),
      question: "Asked just before the vault goes",
      session: { kind: "new", idempotency_key: crypto.randomUUID() },
    });
    const ids = JSON.parse(created.text) as { reply_id: string; session_id: string };
    const reply = async () =>
      (
        await runDb(
          Effect.flatMap(testDb, (db) =>
            db.account.query((d) =>
              d
                .select()
                .from(replies)
                .where(eq(replies.id, uuid(ids.reply_id))),
            ),
          ),
        )
      )[0];
    await vi.waitFor(async () => expect((await reply())?.answer).toBe("Partial answer."), {
      timeout: 10_000,
    });
    const deleted = await fetch(`${currentState().started.url}/v1/vaults/${id.vault}`, {
      method: "DELETE",
      headers: authHeaders(currentState().token),
    });
    expect(deleted.status).toBe(204);
    await vi.waitFor(async () => expect((await reply())?.status).toBe("stopped"), {
      timeout: 10_000,
    });
    await vi.waitFor(() => expect(released).toBe(true));
    expect(language.streamCalls).toHaveLength(2);
    expect(
      (await readSessionEvents(ids.session_id)).filter((event) => event.type === "settlement"),
    ).toMatchObject([{ outcome: { status: "stopped" }, answer: "Partial answer." }]);
    const kept = await getWithToken(`/vaults/${id.vault}/sessions/${ids.session_id}`);
    expect(kept.status).toBe(200);
    expect(await kept.json()).toMatchObject({
      activity: null,
      exchanges: [{ answer: "Partial answer.", status: "stopped" }],
    });
    expect(
      (
        await api(repliesPath, {
          exchange_id: crypto.randomUUID(),
          question: "A follow-up to a vault that is gone",
          session: { kind: "existing", id: ids.session_id },
        })
      ).response.status,
    ).toBe(403);
  });

  it("fences the real progress flush and Stop request after a result is frozen", async () => {
    let markWaiting!: () => void;
    const waiting = new Promise<void>((resolve) => {
      markWaiting = resolve;
    });
    const publishing = await Effect.runPromise(Deferred.make<void>());
    const publish = await Effect.runPromise(Deferred.make<void>());
    let interrupted = false;
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "stream",
          stream: Stream.make(tokenPart("In-flight partial")).pipe(
            Stream.concat(Stream.fromEffectDrain(Effect.sync(markWaiting))),
            Stream.concat(Stream.never),
            Stream.ensuring(Effect.sync(() => (interrupted = true))),
          ),
        },
      ],
    });
    await startHarness({
      language,
      historyStore: (store) => ({
        ...store,
        commit: (address, writes, receipt) =>
          Effect.gen(function* () {
            if (writes.some((write) => write.type === "settlement")) {
              yield* Deferred.succeed(publishing, undefined);
              yield* Deferred.await(publish);
            }
            return yield* store.commit(address, writes, receipt);
          }),
      }),
    });
    try {
      const replyId = Uuid.make(crypto.randomUUID());
      const created = await api(repliesPath, {
        reply_id: replyId,
        exchange_id: crypto.randomUUID(),
        question: "Freeze an active response",
        session: { kind: "new", idempotency_key: crypto.randomUUID() },
      });
      expect(created.response.status).toBe(202);
      await waiting;
      const frozen = await runDb(
        Effect.gen(function* () {
          const db = yield* testDb;
          const settlement = yield* ReplySettlement;
          yield* settlement.begin(replyId, { ...completion(), answer: "Frozen answer" });
          return (yield* db.account.query((d) =>
            d.select().from(replies).where(eq(replies.id, replyId)),
          ))[0];
        }),
      );
      expect(frozen.status).toBe("settling");
      expect((await api(`${repliesPath}/${replyId}/stop`, {})).response.status).toBe(204);
      await Effect.runPromise(Deferred.await(publishing));
      expect(interrupted).toBe(true);
      const current = await runDb(
        Effect.gen(function* () {
          const db = yield* testDb;
          return (yield* db.account.query((d) =>
            d.select().from(replies).where(eq(replies.id, replyId)),
          ))[0];
        }),
      );
      expect(current).toEqual(frozen);
      await Effect.runPromise(Deferred.succeed(publish, undefined));
      expect(replySnapshots((await tailReply(replyId)).text).at(-1)).toMatchObject({
        status: "completed",
        answer: "Frozen answer",
      });
    } finally {
      await Effect.runPromise(Deferred.succeed(publish, undefined));
    }
  });

  it("keeps completed replies unchanged and restricts stopping to the reply owner", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Finished."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const result = await runReply({ question: "A short question" });
    const replyId = result.snapshots.at(-1)!.reply_id;
    expect((await api(`${repliesPath}/${replyId}/stop`, {})).response.status).toBe(204);
    expect(replySnapshots((await tailReply(replyId)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Finished.",
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const service = yield* RepliesService;
        yield* db.account.write((d) =>
          d
            .update(replies)
            .set({ status: "running", stopRequested: true })
            .where(eq(replies.id, uuid(replyId))),
        );
        yield* service.reconcileOnce();
      }),
    );
    expect(replySnapshots((await tailReply(replyId)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Finished.",
    });
    expect((await api(`${repliesPath}/${crypto.randomUUID()}/stop`, {})).response.status).toBe(404);
    await insertUser(id.bob, "stop-bob@example.com");
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.vault(id.vault).write((d) =>
          d.insert(vaultMemberships).values({
            id: uuid(crypto.randomUUID()),
            userId: id.bob,
            role: "VIEWER",
          }),
        ),
      ),
    );
    const bobToken = await issueToken(id.bob);
    const forbidden = await apiWithToken(`${repliesPath}/${replyId}/stop`, {}, bobToken);
    expect(forbidden.response.status).toBe(404);
    const privateStream = await fetch(
      `${currentState().started.url}/v1${repliesPath}/${replyId}/stream`,
      {
        headers: authHeaders(bobToken),
      },
    );
    expect(privateStream.status).toBe(404);
    expect(await privateStream.text()).not.toContain("Finished.");
    expect(language.streamCalls).toHaveLength(2);
  });

  it("stops an authorized private stream before sending progress after membership is revoked", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });
    await insertUser(id.bob, "revoked-bob@example.com");
    const events = await runDb(
      Effect.gen(function* () {
        const service = yield* RepliesService;
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d.insert(vaultMemberships).values({
            id: uuid(crypto.randomUUID()),
            userId: id.bob,
            role: "EDITOR",
          }),
        );
        const accepted = yield* acceptReply(
          id.bob,
          id.vault,
          Schema.decodeUnknownSync(CreateReplyRequest)({
            reply_id: crypto.randomUUID(),
            exchange_id: crypto.randomUUID(),
            question: "Private progress",
            session: { kind: "new", idempotency_key: "revoke-private-stream" },
          }),
        );
        yield* db.account.write((d) =>
          d
            .update(replies)
            .set({ answer: "Progress must stay private" })
            .where(eq(replies.id, accepted.reply_id)),
        );
        const stream = yield* service.stream(
          yield* memberGrant(id.bob, id.vault),
          accepted.reply_id,
        );
        return yield* Stream.runCollect(
          stream.pipe(
            Stream.tap((event) =>
              event.event === "connected"
                ? db
                    .vault(id.vault)
                    .write((d) =>
                      d.delete(vaultMemberships).where(eq(vaultMemberships.userId, id.bob)),
                    )
                : Effect.void,
            ),
          ),
        );
      }),
    );
    expect(events.map((event) => event.event)).toEqual(["connected"]);
    expect(JSON.stringify(events)).not.toContain("Progress must stay private");
    expect(language.streamCalls).toHaveLength(0);
  });
});
