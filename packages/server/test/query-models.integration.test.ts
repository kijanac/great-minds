import { llmCostEvents } from "@great-minds/database";
import { authHeaders } from "./fixtures/web-session.ts";
import { testDb } from "./fixtures/test-db.ts";
import { Effect, Option, Stream } from "effect";
import { describe, expect, it } from "vitest";
import { ModelProviderError } from "../src/platform/llm.ts";
import { sanitizedStreamError, truncatedAnswerError } from "../src/conversations/query.ts";
import {
  answerRound,
  finishPart,
  makeCostLookup,
  makeScriptedLanguageModel,
  retryableModelError,
  tokenPart,
  toolCallPart,
} from "./query-stubs.ts";
import {
  runDb,
  startHarness,
  startLiveHarness,
  currentState,
  getWithToken,
  id,
  readSessionEvents,
  api,
  runReply,
  stopHarness,
  useQuery,
} from "./fixtures/query.ts";

describe("model failures, fallback and cost", () => {
  useQuery();

  it("fails model-step defects without retry and persists sanitized mid-loop failures", async () => {
    const defectLanguage = makeScriptedLanguageModel({
      streams: [{ kind: "stream", stream: Stream.die(new Error("stub defect detail")) }],
    });
    await startHarness({ language: defectLanguage });
    const defect = await runReply({ question: "break the model step" });
    expect(defect.snapshots.at(-1)).toMatchObject({
      status: "failed",
      error:
        "Reply interrupted before an external response could be saved. It was not retried automatically.",
    });
    expect(defect.text).not.toContain("stub defect detail");
    await stopHarness();

    const loopLanguage = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-list", "list_articles", { contains: "Alpha" }),
            finishPart("tool_calls", "ok-round"),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Partial answer that may be incomplete.")],
          errorAfterParts: new ModelProviderError({ message: "secret provider detail" }),
        },
      ],
    });
    await startHarness({ language: loopLanguage });
    const loop = await runReply({ question: "break loop" });
    expect(loop.snapshots.at(-1)).toMatchObject({
      status: "failed",
      answer: "Partial answer that may be incomplete.",
      error: "Something went wrong while answering. Try again in a minute.",
      sources: [{ type: "query", label: "contains: Alpha" }],
    });
    expect(loop.text).not.toContain("secret provider detail");
    expect(loop.text).toContain("event: done\n");
  });

  it("continues invisibly on retryable primary-model fallback", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "fail", error: retryableModelError("429") },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Fallback"), finishPart("stop", "fallback-gen")] },
      ],
    });
    await startHarness({ language });

    const { snapshots } = await runReply({ question: "fallback please" });

    expect(language.streamCalls.map((call) => call.model)).toEqual([
      "primary/test-model",
      "fallback/test-model",
      "fallback/test-model",
    ]);
    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Fallback" });
  });

  it("falls through to the next model on a transient provider failure and fails a truncated answer", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "fail",
          error: new ModelProviderError({ message: "provider returned 503", transient: true }),
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Fallback"), finishPart("stop", "fallback-gen")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Cut off mid"), finishPart("length", "length-gen")] },
        answerRound(),
        { kind: "parts", parts: [finishPart("stop", "empty-gen")] },
        { kind: "parts", parts: [finishPart("stop", "empty-after-nudge")] },
      ],
    });
    await startHarness({ language });

    expect((await runReply({ question: "transient please" })).snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Fallback",
    });
    expect(language.streamCalls.map((call) => call.model)).toEqual([
      "primary/test-model",
      "fallback/test-model",
      "fallback/test-model",
    ]);
    expect((await runReply({ question: "too long" })).snapshots.at(-1)).toMatchObject({
      status: "failed",
      answer: "Cut off mid",
      error: truncatedAnswerError,
    });
    expect((await runReply({ question: "say nothing" })).snapshots.at(-1)).toMatchObject({
      status: "failed",
      error: sanitizedStreamError,
    });
  });

  it("never shows research text from a provider that ignores tool_choice required, and lets research continue", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("Let me check the 1921 speech."), finishPart("stop")] },
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-list", "list_articles", { contains: "Alpha" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("The answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });

    const { snapshots } = await runReply({ question: "ignore required" });

    expect(snapshots.every((snapshot) => !snapshot.answer.includes("1921 speech"))).toBe(true);
    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "The answer." });
    expect(language.streamCalls.map((call) => call.toolChoice)).toEqual([
      "required",
      "required",
      "required",
      "auto",
    ]);
    expect(language.streamCalls[1].messages.at(-1)).toMatchObject({
      role: "user",
      content: expect.stringContaining("Continue your research by calling a tool"),
    });
  });

  it("moves on to the answer after repeated research rounds without a tool call", async () => {
    const narration = {
      kind: "parts",
      parts: [tokenPart("Thinking aloud."), finishPart("stop")],
    } as const;
    const language = makeScriptedLanguageModel({
      streams: [
        narration,
        narration,
        narration,
        { kind: "parts", parts: [tokenPart("Answer anyway."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });

    const { snapshots } = await runReply({ question: "never calls a tool" });

    expect(snapshots.every((snapshot) => !snapshot.answer.includes("Thinking aloud"))).toBe(true);
    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Answer anyway." });
    expect(language.streamCalls.map((call) => call.toolChoice)).toEqual([
      "required",
      "required",
      "required",
      "auto",
    ]);
  });

  it("drops tool calls made in the answer round and keeps the text", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "parts",
          parts: [
            tokenPart("Written answer."),
            toolCallPart(0, "late-call", "list_articles", { contains: "Alpha" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound("second"),
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "only-call", "list_articles", { contains: "Alpha" }),
            finishPart("tool_calls"),
          ],
        },
        { kind: "parts", parts: [tokenPart("Written after the nudge."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });

    expect((await runReply({ question: "ignore none" })).snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Written answer.",
    });
    expect((await runReply({ question: "only a tool call" })).snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Written after the nudge.",
    });
    expect(language.streamCalls.map((call) => call.toolChoice)).toEqual([
      "required",
      "auto",
      "required",
      "auto",
      "auto",
    ]);
  });

  it("replays the answer call's reasoning to the answer round without storing it", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            { type: "reasoning", text: "Enough read; time to answer." },
            toolCallPart(0, "end-research", "answer", {}),
            finishPart("tool_calls"),
          ],
        },
        { kind: "parts", parts: [tokenPart("The answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Second answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const first = await runReply({ question: "replay reasoning" });
    expect(first.snapshots.at(-1)).toMatchObject({ status: "completed", answer: "The answer." });
    expect(language.streamCalls[1].messages.slice(-2)).toEqual([
      {
        role: "assistant",
        content: null,
        reasoning_content: "Enough read; time to answer.",
        tool_calls: [
          { id: "end-research", type: "function", function: { name: "answer", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "end-research", content: expect.any(String) },
    ]);
    await runReply({
      question: "and next",
      session: { kind: "existing", id: first.accepted!.session_id },
    });
    const followUp = JSON.stringify(language.streamCalls[2].messages);
    expect(followUp).toContain("The answer.");
    expect(followUp).not.toContain("end-research");
    expect(followUp).not.toContain("Enough read; time to answer.");
  });

  it("falls back to generation cost lookup after done when streamed cost is absent", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Lookup"), finishPart("stop", "lookup-gen")],
        },
      ],
    });
    const costs = makeCostLookup(new Map([["lookup-gen", 0.042]]));
    await startHarness({ language, costs });

    const { snapshots, accepted } = await runReply({ question: "cost fallback" });

    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Lookup" });
    expect(costs.lookups).toEqual(["lookup-gen"]);
    await expect
      .poll(() =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account.query((d) => d.select().from(llmCostEvents));
          }),
        ),
      )
      .toMatchObject([
        { costUsd: "0.042000", model: "primary/test-model", replyId: accepted?.reply_id },
      ]);
  });

  it("does not write a cost row or lookup fallback for zero streamed cost", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Free"), finishPart("stop", "zero-gen", { cost: 0 })],
        },
      ],
    });
    const costs = makeCostLookup(new Map([["zero-gen", 1]]));
    await startHarness({ language, costs });

    const { snapshots } = await runReply({ question: "zero cost" });

    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Free" });
    expect(costs.lookups).toEqual([]);
    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(llmCostEvents)).pipe(Effect.orDie);
      }),
    );
    expect(rows).toHaveLength(0);
  });

  it("doesn't overwrite a rename with a late title or send a named conversation again", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const language = makeScriptedLanguageModel({
      streams: [answerRound(), { kind: "parts", parts: [tokenPart("Answer"), finishPart("stop")] }],
      completions: [
        { text: "Cut off", finishReason: "length", usage: { cost: 0.0007 } },
        Effect.promise(async () => {
          await gate;
          return { text: "Model title", finishReason: "stop", usage: { cost: 0.001 } };
        }),
      ],
    });
    await startHarness({ language });
    const { accepted } = await runReply({ question: "A question\n\nwith paragraphs" });
    if (!accepted) throw new Error("Question not accepted");
    const history = await readSessionEvents(accepted.session_id);
    const path = `/vaults/${id.vault}/sessions/${accepted.session_id}`;
    const generate = () => api(`${path}/title`, undefined);
    expect((await generate()).response.status).toBe(503);
    const pending = generate();
    try {
      await expect.poll(() => language.completeCalls.length).toBe(2);
      const { started, token } = currentState();
      const rename = await fetch(`${started.url}/v1${path}`, {
        method: "PATCH",
        headers: { ...authHeaders(token), "content-type": "application/json" },
        body: JSON.stringify({ title: "My name" }),
      });
      expect(rename.status).toBe(200);
    } finally {
      release();
    }
    expect(JSON.parse((await pending).text)).toEqual({ title: "My name" });
    expect(JSON.parse((await generate()).text)).toEqual({ title: "My name" });
    expect(language.completeCalls).toHaveLength(2);
    expect(language.completeCalls[0]?.reasoningEffort).toBeUndefined();
    expect(await readSessionEvents(accepted.session_id)).toEqual(history);
    const month = new Date().toISOString().slice(0, 7);
    const report = await getWithToken(`/costs/usage?month=${month}&scope=personal`);
    expect(await report.json()).toMatchObject({
      conversations: [
        {
          session_id: accepted.session_id,
          title: "My name",
          activity: "query.title",
          micros: 1700,
        },
      ],
    });
  });

  it("drafts thematic hints through the LLM layer", async () => {
    const language = makeScriptedLanguageModel({
      completions: [{ text: "Prefer debate-centered framing.", generationId: "hint-gen" }],
    });
    await startHarness({ language });

    const ok = await api("/vaults/draft-hint", { description: "center debates" });
    expect(ok.response.status).toBe(200);
    expect(JSON.parse(ok.text)).toEqual({ thematic_hint: "Prefer debate-centered framing." });
    expect(language.completeCalls[0].messages[0]).toEqual({
      role: "system",
      content:
        "You translate a user's free-form description of their knowledge base " +
        "into a one-paragraph editorial steer for an LLM that decides how to " +
        "frame canonical wiki topics. The steer should describe what kinds of " +
        "framings to prefer (e.g. event-centric vs biographical, debate-centric " +
        "vs descriptive) given the user's domain. Keep it 2–4 sentences, " +
        "concrete, and actionable. Do not include preamble, headings, or " +
        "quotation marks — return only the steer text.",
    });

    const bad = await api("/vaults/draft-hint", { description: "   " });
    expect(bad.response.status).toBe(400);
    expect(JSON.parse(bad.text)).toMatchObject({ detail: "description required" });
  });

  it("returns draft-hint 503 before blank-description validation when the LLM key is missing", async () => {
    const language = makeScriptedLanguageModel({ completions: [] });
    await startHarness({
      language,
      configOverrides: { openRouterApiKey: Option.none() },
    });

    const response = await api("/vaults/draft-hint", { description: "   " });

    expect(response.response.status).toBe(503);
    expect(JSON.parse(response.text)).toMatchObject({
      detail: "LLM service not configured (OPENROUTER_API_KEY missing)",
    });
    expect(language.completeCalls).toHaveLength(0);
  });

  it.skipIf(process.env.RUN_LIVE_LLM_SMOKE !== "1")(
    "completes a live one-round OpenRouter smoke and records cost",
    async () => {
      await startLiveHarness();

      const { response, snapshots } = await runReply({
        question:
          "Use list_articles first to orient on Alpha, then answer in one short sentence with a citation.",
      });

      expect(response.status).toBe(200);
      expect(snapshots.at(-1)?.status).toBe("completed");
      expect(snapshots.at(-1)?.sources.length).toBeGreaterThan(0);
      expect(snapshots.at(-1)?.answer.length).toBeGreaterThan(0);
      const rows = await runDb(
        Effect.gen(function* () {
          const db = yield* testDb;
          return yield* db.account.query((d) => d.select().from(llmCostEvents)).pipe(Effect.orDie);
        }),
      );
      expect(rows.length).toBeGreaterThanOrEqual(1);
      expect(Number(rows[0].costUsd)).toBeGreaterThan(0);
    },
  );
});
