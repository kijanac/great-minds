import { replies } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import {
  CreateReplyRequest,
  CreateReplyResponse,
  SessionId,
  SessionResponse,
  ShareOverview,
  Uuid,
} from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";
import { loggerTo } from "../src/platform/logging.ts";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import { ModelProviderError, parseChatStream } from "../src/platform/llm.ts";
import { RepliesService, ReplyWorkflow } from "../src/conversations/replies.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { storageBackendError } from "../src/platform/storage/object-store.ts";
import { mcpKey } from "./fixtures/web-session.ts";
import { answerRound, finishPart, makeScriptedLanguageModel, tokenPart } from "./query-stubs.ts";
import {
  initialTime,
  id,
  EX_ACCEPTED_ONCE,
  EX_FAILED,
  EX_RETRY,
  currentState,
  acceptReply,
  runDb,
  issueToken,
  insertUser,
  startHarness,
  api,
  apiWithToken,
  replySnapshots,
  runReply,
  finishReply,
  tailReply,
  retryReply,
  readSessionEvents,
  getWithToken,
  repliesPath,
  stopHarness,
  lengthCue,
  useQuery,
} from "./fixtures/query.ts";

describe("accepting and retrying a reply", () => {
  useQuery();

  it("freezes an accepted inline question's mode and lets each later question choose", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Brief answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Further answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Brief again."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const input = Schema.decodeUnknownSync(CreateReplyRequest)({
      reply_id: crypto.randomUUID(),
      exchange_id: crypto.randomUUID(),
      question: "Why this passage?",
      inline: true,
      session: {
        kind: "new",
        idempotency_key: "inline-before-prepare",
        origin: {
          kind: "document",
          doc_path: "wiki/alpha.md",
          origin_scope: "vault",
          passage: {
            quote: "Alpha",
            context: "Alpha article body.",
            section: null,
            occurrence: 1,
          },
        },
      },
    });
    const today = () => `Today's date is ${new Date().toISOString().slice(0, 10)} (UTC).`;
    const dayBefore = today();
    const accepted = await runDb(acceptReply(id.alice, id.vault, input));
    expect(language.streamCalls).toHaveLength(0);
    expect((await api(repliesPath, input)).response.status).toBe(202);
    expect(replySnapshots((await tailReply(accepted.reply_id)).text).at(-1)?.status).toBe(
      "completed",
    );
    expect(String(language.streamCalls[0].messages[0].content)).toContain("This is a BTW");
    const prompt = String(language.streamCalls[0].messages[0].content);
    expect([dayBefore, today()].some((line) => prompt.includes(line))).toBe(true);
    const next = await runReply({
      question: "Take this further",
      session: { kind: "existing", id: accepted.session_id },
    });
    expect(next.snapshots.at(-1)?.status).toBe("completed");
    expect(String(language.streamCalls[2].messages[0].content)).not.toContain("This is a BTW");
    const inline = await runReply({
      question: "And briefly?",
      inline: true,
      session: { kind: "existing", id: accepted.session_id },
    });
    expect(inline.snapshots.at(-1)?.status).toBe("completed");
    expect(String(language.streamCalls[4].messages[0].content)).toContain("This is a BTW");
    const records = await readSessionEvents(accepted.session_id);
    expect(
      records
        .filter((record) => record.type === "settlement")
        .map((record) => record.generation?.mode),
    ).toEqual(["btw", "query", "btw"]);
    expect(language.streamCalls).toHaveLength(6);
  });

  it("redispatches a marked operation when its workflow is absent without generating twice", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Reconciled once."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const input = Schema.decodeUnknownSync(CreateReplyRequest)({
      reply_id: crypto.randomUUID(),
      exchange_id: crypto.randomUUID(),
      question: "Recover missing dispatch",
      session: { kind: "new", idempotency_key: "missing-dispatch" },
    });
    const accepted = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const result = yield* acceptReply(id.alice, id.vault, input);
        yield* db.account.write((d) =>
          d
            .update(replies)
            .set({ dispatchedAt: initialTime })
            .where(eq(replies.id, result.reply_id)),
        );
        const service = yield* RepliesService;
        yield* Effect.all([service.reconcileOnce(), service.reconcileOnce()], { concurrency: 2 });
        return result;
      }),
    );
    expect(replySnapshots((await tailReply(accepted.reply_id)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Reconciled once.",
    });
    expect(language.streamCalls).toHaveLength(2);
  });

  it("revisits older obligations even while newer conversations are admitted", async () => {
    let blocked = false;
    const observed: SessionId[] = [];
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({
      language,
      historyStore: (histories) => ({
        ...histories,
        read: (address, receipt) => {
          if (!blocked) return histories.read(address, receipt);
          observed.push(address.session_id);
          return Effect.fail(
            storageBackendError("read", address.session_id, new Error("Injected outage")),
          );
        },
      }),
    });
    const accept = (suffix: string) =>
      runDb(
        acceptReply(
          id.alice,
          id.vault,
          Schema.decodeUnknownSync(CreateReplyRequest)({
            reply_id: `00000000-0000-4000-8000-00000000900${suffix}`,
            exchange_id: crypto.randomUUID(),
            question: "Still owed",
            session: { kind: "new", idempotency_key: `fair-scan-${suffix}` },
          }),
        ),
      );
    const first = await accept("1");
    const second = await accept("2");
    blocked = true;
    await runDb(Effect.flatMap(RepliesService, (service) => service.reconcileOnce()));
    blocked = false;
    await accept("3");
    blocked = true;
    await runDb(Effect.flatMap(RepliesService, (service) => service.reconcileOnce()));
    await runDb(Effect.flatMap(RepliesService, (service) => service.reconcileOnce()));
    expect(observed).toEqual([first.session_id, second.session_id, first.session_id]);
    expect(language.streamCalls).toHaveLength(0);
  });

  it("settles failed preparation after history recovery without silently generating a response", async () => {
    let unavailable = false;
    const log = vi.fn<(event: string, fields: Record<string, unknown>) => void>();
    const diagnostic = "storage read refused";
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Recovered after storage."), finishPart("stop")] },
      ],
    });
    await startHarness({
      language,
      logger: loggerTo(({ event, fields }) => log(event, fields)),
      historyStore: (histories) => ({
        ...histories,
        read: (address, receipt) =>
          unavailable
            ? Effect.fail(storageBackendError("read", address.session_id, new Error(diagnostic)))
            : histories.read(address, receipt),
      }),
    });
    const input = Schema.decodeUnknownSync(CreateReplyRequest)({
      reply_id: crypto.randomUUID(),
      exchange_id: crypto.randomUUID(),
      question: "Wait for history",
      session: { kind: "new", idempotency_key: "suspended-preparation" },
    });
    const accepted = await runDb(acceptReply(id.alice, id.vault, input));
    unavailable = true;
    expect((await api(repliesPath, input)).response.status).toBe(202);
    await vi.waitFor(
      async () => {
        const state = await runDb(
          Effect.gen(function* () {
            return yield* ReplyWorkflow.poll(
              yield* ReplyWorkflow.executionId({ replyId: accepted.reply_id }),
            );
          }),
        );
        expect(Option.isSome(state) ? state.value._tag : null).toBe("Complete");
      },
      { timeout: 10_000 },
    );
    expect(language.streamCalls).toHaveLength(0);
    expect(log.mock.calls).toContainEqual([
      "reply_generation_step_failed",
      expect.objectContaining({
        reply_id: accepted.reply_id,
        generation_cursor: 0,
        error_type: "Error",
        error_message: diagnostic,
        stack: expect.stringContaining("StorageBackendError"),
      }),
    ]);
    unavailable = false;
    await runDb(Effect.flatMap(RepliesService, (service) => service.reconcileOnce()));
    expect(replySnapshots((await tailReply(accepted.reply_id)).text).at(-1)).toMatchObject({
      status: "failed",
      answer: "",
    });
    expect(language.streamCalls).toHaveLength(0);
    const retried = await retryReply(accepted.reply_id);
    expect(retried.response.status).toBe(202);
    const retryId = Schema.decodeUnknownSync(Uuid)(JSON.parse(retried.text).reply_id);
    expect(replySnapshots((await tailReply(retryId)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Recovered after storage.",
    });
    expect(language.streamCalls).toHaveLength(2);
  });

  it("returns HTTP errors before opening SSE for non-member, missing vault, and missing LLM key", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });

    await insertUser(id.bob, "bob-query@example.com");
    const bobToken = await issueToken(id.bob);
    const nonMember = await apiWithToken(
      repliesPath,
      {
        question: "No access",
        exchange_id: crypto.randomUUID(),
        session: { kind: "new", idempotency_key: crypto.randomUUID() },
      },
      bobToken,
    );
    expect(nonMember.response.status).toBe(403);
    expect(nonMember.response.headers.get("content-type") ?? "").not.toContain("text/event-stream");
    expect(JSON.parse(nonMember.text)).toMatchObject({
      detail: "Only vault members can perform this action",
    });

    const unknown = await api("/vaults/00000000-0000-4000-8000-000000029999/replies", {
      question: "Missing",
      exchange_id: crypto.randomUUID(),
      session: { kind: "new", idempotency_key: crypto.randomUUID() },
    });
    expect(unknown.response.status).toBe(403);
    expect(unknown.response.headers.get("content-type") ?? "").not.toContain("text/event-stream");
    expect(JSON.parse(unknown.text)).toMatchObject({
      detail: "Only vault members can perform this action",
    });

    await stopHarness();

    const noKeyLanguage = makeScriptedLanguageModel({ streams: [] });
    await startHarness({
      language: noKeyLanguage,
      configOverrides: { openRouterApiKey: Option.none() },
    });
    const noKey = await api(repliesPath, {
      question: "No key",
      exchange_id: crypto.randomUUID(),
      session: { kind: "new", idempotency_key: crypto.randomUUID() },
    });
    expect(noKey.response.status).toBe(503);
    expect(noKey.response.headers.get("content-type") ?? "").not.toContain("text/event-stream");
    expect(JSON.parse(noKey.text)).toMatchObject({
      detail: "LLM service not configured (OPENROUTER_API_KEY missing)",
    });
    expect(noKeyLanguage.streamCalls).toHaveLength(0);
  });

  it("rejects missing or malformed session destinations before generating a reply", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });
    for (const destination of [
      {},
      { kind: "ephemeral" },
      { session: { kind: "existing" } },
      { session: { kind: "new" } },
      { exchange_id: "../../wiki/index", session: { kind: "existing", id: "schema-only" } },
      {
        session: {
          kind: "new",
          idempotency_key: "bad-exchange",
          origin: {
            kind: "answer",
            session_id: "schema-only",
            exchange_id: "../../wiki/index",
            passage: {
              quote: "passage",
              context: "passage",
              section: null,
              occurrence: 1,
            },
          },
        },
      },
      {
        session: {
          kind: "new",
          idempotency_key: "incomplete-anchor",
          origin: { kind: "answer", passage: { quote: "incomplete passage" } },
        },
      },
    ]) {
      const result = await api(repliesPath, {
        exchange_id: crypto.randomUUID(),
        question: "Why?",
        ...destination,
      });
      expect(result.response.status).toBe(422);
    }
    expect(language.streamCalls).toHaveLength(0);
  });

  it("replays client-keyed reply acceptance without duplicating work", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Accepted once."), finishPart("stop", "accepted-once")],
        },
      ],
    });
    await startHarness({ language });

    const replyId = crypto.randomUUID();
    const payload = {
      reply_id: replyId,
      exchange_id: EX_ACCEPTED_ONCE,
      question: "Accept this once",
      session: { kind: "new", idempotency_key: "accepted-once-session" },
    };
    const first = await api(repliesPath, payload);
    const replayed = await api(repliesPath, payload);
    expect(first.response.status).toBe(202);
    expect(replayed.response.status).toBe(202);
    expect(JSON.parse(replayed.text)).toEqual(JSON.parse(first.text));

    const reusedForDifferentRequest = await api(repliesPath, {
      ...payload,
      question: "This is a different request",
    });
    expect(reusedForDifferentRequest.response.status).toBe(409);
    expect(JSON.parse(reusedForDifferentRequest.text)).toMatchObject({
      detail: "Reply id already belongs to another request",
    });

    const identifiers = Schema.decodeUnknownSync(CreateReplyResponse)(JSON.parse(first.text));
    expect((await readSessionEvents(identifiers.session_id))[1]).toMatchObject({
      type: "attempt",
      reply_id: replyId,
      exchange_id: EX_ACCEPTED_ONCE,
    });
    const tail = await tailReply(identifiers.reply_id);
    expect(replySnapshots(tail.text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Accepted once.",
    });
    expect(language.streamCalls).toHaveLength(2);

    const events = (await readSessionEvents(identifiers.session_id)).filter(
      (event) => event.type !== "conversation",
    );
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.reply_id)).toEqual([replyId, replyId]);
    expect(events.map((event) => event.type)).toEqual(["attempt", "settlement"]);
  });

  it("keeps an unfinished provider stream private without fallback and allows explicit retry", async () => {
    const partial = "Private partial must not be shared.";
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "stream",
          stream: parseChatStream(
            HttpClientResponse.fromWeb(
              HttpClientRequest.get("http://provider.test"),
              new Response(
                `data: ${JSON.stringify({
                  choices: [{ delta: { content: partial }, finish_reason: null }],
                })}\n\n`,
              ),
            ),
          ),
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Explicit retry."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });

    const created = await api(repliesPath, {
      exchange_id: EX_FAILED,
      question: "Fail this answer",
      session: { kind: "new", idempotency_key: "failed-session-key" },
    });
    const identifiers = JSON.parse(created.text) as {
      reply_id: string;
      session_id: string;
    };
    const tail = await tailReply(identifiers.reply_id);
    expect(replySnapshots(tail.text).at(-1)).toMatchObject({
      status: "failed",
      error: "Something went wrong while answering. Try again in a minute.",
    });

    const events = await readSessionEvents(identifiers.session_id);
    expect(events.filter((event) => event.type === "attempt")).toEqual([
      expect.objectContaining({ exchange_id: EX_FAILED, reply_id: identifiers.reply_id }),
    ]);
    expect(events.filter((event) => event.type === "settlement")).toEqual([
      expect.objectContaining({
        reply_id: identifiers.reply_id,
        outcome: {
          status: "failed",
          code: "generation_failed",
          message: "Something went wrong while answering. Try again in a minute.",
        },
        answer: partial,
      }),
    ]);
    const privateRead = await getWithToken(
      `/vaults/${id.vault}/sessions/${identifiers.session_id}`,
    );
    const privateBody = await privateRead.text();
    expect(privateBody).toContain(partial);
    expect(privateBody).toContain('"status":"failed"');
    expect(privateBody).not.toContain("context_messages");
    expect(privateBody).not.toContain("system_prompt_hash");
    const promotion = await api(
      `/vaults/${id.vault}/sessions/${identifiers.session_id}/exchanges/${EX_FAILED}/promote`,
      {},
    );
    expect(promotion.response.status).toBe(400);
    expect(JSON.parse(promotion.text)).toMatchObject({
      detail: "Only completed or stopped answers can be promoted",
    });
    const shareResponse = await api("/shares", {
      subject_kind: "session",
      subject_id: identifiers.session_id,
    });
    expect(shareResponse.response.status).toBe(201);
    const shared = Schema.decodeUnknownSync(ShareOverview)(JSON.parse(shareResponse.text));
    const publicRead = await fetch(
      `${currentState().started.url}/v1/public/shares/${shared.token}`,
    );
    expect(publicRead.status).toBe(200);
    const publicBody = await publicRead.text();
    expect(publicBody).not.toContain(partial);
    expect(publicBody).not.toContain("context_messages");
    expect(publicBody).not.toContain("system_prompt_hash");
    expect(language.streamCalls.map((call) => call.model)).toEqual([
      "primary/test-model",
      "primary/test-model",
    ]);
    const retried = await retryReply(identifiers.reply_id);
    expect(retried.response.status).toBe(202);
    const retriedTail = await tailReply(JSON.parse(retried.text).reply_id);
    expect(replySnapshots(retriedTail.text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Explicit retry.",
    });
    expect(language.streamCalls.map((call) => call.model)).toEqual([
      "primary/test-model",
      "primary/test-model",
      "primary/test-model",
      "primary/test-model",
    ]);
  });

  it("retries the original document question without later context", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Incomplete answer.")],
          errorAfterParts: new ModelProviderError({ message: "provider secret" }),
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("A later answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Complete answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const first = await finishReply(
      {
        exchange_id: EX_RETRY,
        question: "Try this answer",
        session: {
          kind: "new",
          idempotency_key: "retry-session",
          origin: {
            kind: "document",
            doc_path: "raw/texts/source.md",
            origin_scope: "vault",
            passage: {
              quote: "The highlighted claim.",
              context: "The surrounding passage.",
              section: null,
              occurrence: 1,
            },
          },
        },
      },
      "failed",
    );
    await finishReply({
      question: "A later question",
      session: { kind: "existing", id: first.session_id },
    });
    const retryId = crypto.randomUUID();
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, currentState().token),
    );
    const retried = await mcp.call("retry_reply", {
      vault_id: id.vault,
      reply_id: first.reply_id,
      next_reply_id: retryId,
    });
    const replay = await retryReply(first.reply_id, retryId);
    expect(replay.response.status).toBe(202);
    expect(retried.result).toMatchObject({ structuredContent: JSON.parse(replay.text) });
    expect(Schema.decodeUnknownSync(CreateReplyResponse)(JSON.parse(replay.text))).toEqual({
      reply_id: retryId,
      session_id: first.session_id,
    });
    expect(replySnapshots((await tailReply(retryId)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "Complete answer.",
      error: null,
    });
    const messages = language.streamCalls[4]!.messages;
    expect(
      messages.filter((message) => message.role === "user").map((message) => message.content),
    ).toEqual([
      lengthCue(
        'Passage:\n> The surrounding passage.\n\nHighlighted: "The highlighted claim."\n\nTry this answer',
      ),
    ]);
    expect(String(messages[0].content)).not.toContain("This is a BTW");
    expect(language.streamCalls).toHaveLength(6);
    expect((await readSessionEvents(first.session_id)).at(-2)).toMatchObject({
      type: "attempt",
      reply_id: retryId,
      exchange_id: EX_RETRY,
      parent_reply_id: null,
      previous_attempt_id: first.reply_id,
    });
    expect((await retryReply(retryId)).response.status).toBe(400);
  });

  it("chains past a failed reply without losing it from private history", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("A."), finishPart("stop")] },
        { kind: "fail", error: new ModelProviderError({ message: "provider secret" }) },
        answerRound(),
        { kind: "parts", parts: [tokenPart("C."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const root = await finishReply({ question: "First question" });
    const session = { kind: "existing", id: root.session_id };
    await finishReply({ question: "Second question", session }, "failed");
    await finishReply({ question: "Third question", session });
    expect(
      language.streamCalls[3]!.messages.filter((message) => message.role !== "system").map(
        (message) => [message.role, message.content],
      ),
    ).toEqual([
      ["user", lengthCue("First question")],
      ["assistant", "A."],
      ["user", lengthCue("Third question")],
    ]);
    const saved = Schema.decodeUnknownSync(SessionResponse)(
      await (await getWithToken(`/vaults/${id.vault}/sessions/${root.session_id}`)).json(),
    );
    expect(
      saved.exchanges.map((exchange) => [exchange.query, exchange.answer, exchange.status]),
    ).toEqual([
      ["First question", "A.", "completed"],
      ["Second question", "", "failed"],
      ["Third question", "C.", "completed"],
    ]);
  });
});
