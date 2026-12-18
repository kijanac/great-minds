import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { llmCostEvents, prompts, replies } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { CreateReplyResponse, SessionResponse } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { assert, describe, expect, it } from "vitest";
import { promptContentHash } from "../src/platform/crypto.ts";
import { ModelProviderError, type LlmMessage } from "../src/platform/llm.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { authHeaders, mcpKey } from "./fixtures/web-session.ts";
import {
  answerRound,
  finishPart,
  makeCostLookup,
  makeScriptedLanguageModel,
  tokenPart,
  toolCallPart,
} from "./query-stubs.ts";
import {
  uuid,
  id,
  EX_ANCHORED,
  EX_BRANCH_PARENT,
  EX_BRANCH_BTW_1,
  EX_BRANCH_BTW_2,
  currentState,
  runDb,
  writeVaultFile,
  writeUserFile,
  startHarness,
  replySnapshots,
  runReply,
  finishReply,
  tailReply,
  retryReply,
  readSessionBytes,
  readSessionEvents,
  getWithToken,
  originReadHits,
  lengthCue,
  briefCue,
  useQuery,
} from "./fixtures/query.ts";

const readRound = (callId: string, path: string) => ({
  kind: "parts" as const,
  parts: [toolCallPart(0, callId, "read_document", { path }), finishPart("tool_calls")],
});
const modelText = (content: string) => ({
  kind: "parts" as const,
  parts: [tokenPart(content), finishPart("stop")],
});

describe("what a reply is given and returns", () => {
  useQuery();

  it("returns the saved answer and citations through MCP ask", async () => {
    const answer = "See [Alpha](wiki/alpha.md).";
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "read", "read_document", { path: "wiki/alpha.md" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart(answer), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, currentState().token),
    );
    expect((await mcp.call("read_vault_config", { vault_id: id.vault })).result).toMatchObject({
      structuredContent: { guidance: "Answer as a historian of the period." },
    });
    const asked = await mcp.call("ask", { vault_id: id.vault, question: "What is here?" });
    const [row] = await runDb(
      Effect.flatMap(testDb, (db) => db.account.query((d) => d.select().from(replies))),
    );
    assert(row?.status === "completed");
    expect(asked.result).toMatchObject({
      structuredContent: {
        session_id: row.sessionId,
        answer,
        citations: [
          { n: 1, label: "Alpha", href: "wiki/alpha.md", path: "wiki/alpha.md", kind: "article" },
        ],
      },
    });
    expect((await readSessionEvents(row.sessionId)).at(-1)).toMatchObject({
      type: "settlement",
      outcome: { status: "completed" },
      answer,
    });
  });

  it("builds personal origin context from user storage and degrades missing refs", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Stored answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Missing answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    await writeUserFile(
      id.alice,
      "refs/personal.md",
      "---\nsource_type: document\nurl: https://example.com/personal\norigin: example.com\n---\nPersonal reference body. ^p0\n",
    );
    await writeVaultFile(
      id.vault,
      "refs/personal.md",
      "This vault file must not become the personal origin context.",
    );

    const stored = await runReply({
      question: "What does the reference say?",
      origin_path: "refs/personal.md",
      origin_scope: "personal",
    });
    expect(stored.response.status).toBe(200);
    expect(stored.snapshots.at(-1)?.status).toBe("completed");
    const storedMessages = JSON.stringify(language.streamCalls[0]?.messages);
    expect(storedMessages).toContain("Personal reference body.");
    expect(storedMessages).not.toContain("This vault file must not");

    const missing = await runReply({
      question: "What does the missing reference say?",
      origin_path: "refs/bogus.md",
      origin_scope: "personal",
    });
    expect(missing.response.status).toBe(200);
    expect(missing.snapshots.at(-1)?.status).toBe("completed");
    expect(JSON.stringify(language.streamCalls[2]?.messages)).toContain(
      "Document not found: refs/bogus.md",
    );
  });

  it("keeps a parent's rendered passage citation usable in a BTW answer", async () => {
    const path = "raw/texts/source.md";
    const citation = `[Raw Source](${path}#^p0 "citation")`;
    const language = makeScriptedLanguageModel({
      streams: [
        readRound("read", path),
        answerRound(),
        modelText(`It served Russia [${path}#^p0].`),
        answerRound(),
        modelText(`France needed an ally ${citation}.`),
      ],
    });
    await startHarness({ language });
    await writeVaultFile(id.vault, path, "---\ntitle: Raw Source\n---\nThe alliance. ^p0");
    const parent = await finishReply({ exchange_id: EX_BRANCH_PARENT, question: "Who benefited?" });
    const child = await runReply({
      question: "Why?",
      inline: true,
      session: {
        kind: "new",
        idempotency_key: "reuse-citation",
        origin: {
          kind: "answer",
          session_id: parent.session_id,
          exchange_id: EX_BRANCH_PARENT,
          passage: { quote: "Russia", context: "It served Russia", section: null, occurrence: 1 },
        },
      },
    });
    expect(language.streamCalls.at(-1)?.messages).toContainEqual({
      role: "assistant",
      content: `It served Russia ${citation}.`,
    });
    expect(child.snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: `France needed an ally ${citation}.`,
      citations: [{ n: 1, path, href: `${path}#^p0` }],
    });
  });

  it("records the clean question and keeps the original document read on later turns while it fits", async () => {
    const modelAnswer =
      "[Seen](raw/texts/source.md#^p0), [unseen](raw/texts/source.md#^p1), [unindexed](raw/texts/source.md#^p99).";
    const rendered = "[Seen](raw/texts/source.md#^p0), unseen, unindexed.";
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart(modelAnswer), finishPart("stop")] },
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-latest", "read_document", { path: "wiki/alpha.md" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart(modelAnswer), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart(modelAnswer), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const source = "---\ntitle: Raw Source\n---\nThe original document body. ^p0\n\nLast. ^p99";
    await writeVaultFile(id.vault, "raw/texts/source.md", source);
    const origin = {
      kind: "document",
      doc_path: "raw/texts/source.md",
      origin_scope: "vault",
      passage: {
        quote: "the highlighted claim",
        context: "The surrounding passage.",
        section: null,
        occurrence: 1,
      },
    };
    const root = await finishReply({
      exchange_id: EX_ANCHORED,
      origin_path: origin.doc_path,
      question: "What does this claim imply?",
      session: { kind: "new", idempotency_key: "anchored", origin },
    });
    const composed =
      'Passage:\n> The surrounding passage.\n\nHighlighted: "the highlighted claim"\n\nWhat does this claim imply?';
    const events = await readSessionEvents(root.session_id);
    expect(events[0]).toMatchObject({ type: "conversation", origin });
    expect(events[1]).toMatchObject({ type: "attempt", question: "What does this claim imply?" });
    const recorded = events.find((event) => event.type === "settlement");
    expect(recorded?.context_messages?.filter((message) => message.role === "user")).toEqual([
      { role: "user", content: lengthCue(composed) },
    ]);
    await finishReply({
      question: "What follows?",
      session: { kind: "existing", id: root.session_id },
    });
    const followup = await runReply({
      question: "And then?",
      session: { kind: "existing", id: root.session_id },
      origin_path: origin.doc_path,
    });
    expect(followup.snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: rendered,
    });
    const rootMessages = language.streamCalls[0]!.messages;
    const [read] = originReadHits(rootMessages);
    expect(originReadHits(rootMessages)).toHaveLength(1);
    expect(read.call.function).toEqual({
      name: "read_document",
      arguments: JSON.stringify({ path: origin.doc_path }),
    });
    const toolContent = rootMessages.find(
      (message) => message.role === "tool" && message.tool_call_id === read.call.id,
    )?.content;
    expect(String(toolContent)).toContain(source);
    for (const call of language.streamCalls.slice(1)) {
      const hits = originReadHits(call.messages).filter(
        (hit) => hit.call.function.arguments === read.call.function.arguments,
      );
      expect(hits).toHaveLength(1);
      expect(hits[0].call).toEqual(read.call);
      expect(hits[0].index).toBeLessThan(
        call.messages.findIndex(
          (message) => message.role === "user" && message.content === lengthCue(composed),
        ),
      );
    }
    expect(
      language.streamCalls[2]!.messages.filter((message) => message.role === "user").map(
        (message) => message.content,
      ),
    ).toEqual([lengthCue(composed), lengthCue("What follows?")]);
    expect(
      language.streamCalls[2]!.messages.find(
        (message) => message.role === "tool" && message.tool_call_id === read.call.id,
      )?.content,
    ).toBe(toolContent);
    const third = language.streamCalls[5]!.messages;
    expect(language.streamCalls).toHaveLength(7);
    expect(third).toContainEqual({
      role: "tool",
      tool_call_id: read.call.id,
      content: toolContent,
    });
    const latest = language.streamCalls[3]!.messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-latest",
    );
    expect(latest?.content).toContain("Alpha article body with capital.");
    expect(third).toContainEqual(latest);
    expect(originReadHits(third).find((hit) => hit.call.id === "tc-latest")?.call.function).toEqual(
      {
        name: "read_document",
        arguments: JSON.stringify({ path: "wiki/alpha.md" }),
      },
    );
    expect(
      third.filter((message) => message.role === "user").map((message) => message.content),
    ).toEqual([lengthCue(composed), lengthCue("What follows?"), lengthCue("And then?")]);
    expect(
      third
        .filter((message) => message.role === "assistant" && !message.tool_calls)
        .map((message) => message.content),
    ).toEqual([rendered, rendered]);
  });

  it("compacts twice during BTW research without changing the saved turns or citing recap-only evidence", async () => {
    const raw = "raw/texts/source.md";
    const wiki = "wiki/alpha.md";
    const recap = `Corrected date: May 17, not May 7. Check ${raw}#^p0.`;
    const nextRecap = `${recap} The other lead was ${wiki}#^p0.`;
    const language = makeScriptedLanguageModel({
      streams: [
        readRound("old-read", raw),
        answerRound(),
        modelText("Root answered."),
        ...[
          "Earlier answer.",
          "Recent answer.",
          "First note answered.",
          "Later main answer.",
        ].flatMap((answer) => [answerRound(), modelText(answer)]),
        readRound("earlier-research", wiki),
        modelText(recap),
        readRound("current-reread", raw),
        modelText(nextRecap),
        answerRound(),
        modelText(`[Reread](${raw}#^p0) and [recap only](${wiki}#^p0).`),
      ],
    });
    await startHarness({ language, configOverrides: { queryContextTokens: 32_768 } });
    const personal = "refs/minutes.md";
    await writeUserFile(id.alice, personal, "Exact wording from the personal origin.");
    await writeVaultFile(id.vault, personal, "Wrong vault document with the same path.");
    await writeVaultFile(id.vault, raw, `The original receipt. ${"raw text ".repeat(730)}^p0`);
    await writeVaultFile(id.vault, wiki, `Alpha evidence. ${"wiki text ".repeat(740)}^p0`);
    const root = await finishReply({
      exchange_id: EX_BRANCH_PARENT,
      question: "The corrected date is May 17.",
      origin_path: personal,
      origin_scope: "personal",
      session: {
        kind: "new",
        idempotency_key: "compact-origin",
        origin: {
          kind: "document",
          doc_path: personal,
          origin_scope: "personal",
          passage: {
            quote: "receipt",
            context: "The original receipt.",
            section: null,
            occurrence: 1,
          },
        },
      },
    });
    const main = { kind: "existing", id: root.session_id };
    await finishReply({ question: "Earlier main question", session: main });
    await finishReply({ question: "Recent main question", session: main });
    const branch = await finishReply({
      question: "First note",
      inline: true,
      session: {
        kind: "new",
        idempotency_key: "compact-branch",
        origin: {
          kind: "answer",
          session_id: root.session_id,
          exchange_id: EX_BRANCH_PARENT,
          passage: {
            quote: "Root answered.",
            context: "Root answered.",
            section: null,
            occurrence: 1,
          },
        },
      },
    });
    await finishReply({ question: "Not in the branch: later main fact", session: main });
    const mainBefore = await readSessionBytes(root.session_id);
    const branchBefore = await readSessionBytes(branch.session_id);
    const result = await runReply({
      question: "Check the sources again",
      inline: true,
      session: { kind: "existing", id: branch.session_id },
    });
    expect(result.snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: `[Reread](${raw}#^p0) and recap only.`,
    });
    const followup = language.streamCalls.slice(11);
    const recaps = followup.filter(({ tools }) => tools.length === 0);
    expect(recaps).toHaveLength(2);
    for (const { messages, tools, maxTokens } of followup) {
      expect(Buffer.byteLength(JSON.stringify({ messages, tools }))).toBeLessThanOrEqual(24_576);
      expect(maxTokens).toBe(tools.length === 0 ? 8192 : undefined);
      const pending: string[] = [];
      for (const message of messages) {
        if (message.role === "tool") expect(message.tool_call_id).toBe(pending.shift());
        else {
          expect(pending).toEqual([]);
          if (message.role === "assistant")
            pending.push(...(message.tool_calls ?? []).map(({ id }) => id));
        }
      }
      expect(pending).toEqual([]);
    }
    const recapInputs = recaps.map(({ messages }) => JSON.stringify(messages));
    expect(recapInputs[0]).toContain("The corrected date is May 17.");
    expect(recapInputs[1]).toContain(recap);
    expect(recapInputs[1]).toContain("Alpha evidence.");
    expect(JSON.stringify(followup)).not.toContain("later main fact");
    const answerInput = followup.at(-1)!.messages;
    expect(answerInput).toContainEqual({
      role: "user",
      content: lengthCue("Recent main question"),
    });
    expect(answerInput).toContainEqual({ role: "assistant", content: "First note answered." });
    const recapInput = answerInput.find(
      (m) => typeof m.content === "string" && m.content.includes("Original selected passages"),
    );
    expect(recapInput?.content).toContain("The original receipt.");
    expect(recapInput?.content).not.toContain("Root answered.");
    expect(JSON.stringify(answerInput).match(/Root answered\./g)).toHaveLength(1);
    expect(JSON.stringify(answerInput)).toContain("Exact wording from the personal origin.");
    expect(JSON.stringify(answerInput)).not.toContain("Wrong vault document");
    expect(
      answerInput.some(
        (message) => message.role === "tool" && message.tool_call_id === "earlier-research",
      ),
    ).toBe(false);
    expect(
      answerInput.some(
        (message) => message.role === "tool" && message.tool_call_id === "current-reread",
      ),
    ).toBe(true);
    const branchAfter = await readSessionBytes(branch.session_id);
    expect(branchAfter.subarray(0, branchBefore.length).equals(branchBefore)).toBe(true);
    expect((await readSessionBytes(root.session_id)).equals(mainBefore)).toBe(true);
    const settlement = (await readSessionEvents(branch.session_id)).at(-1);
    assert(settlement?.type === "settlement");
    expect(settlement.context_messages).toContainEqual(
      expect.objectContaining({ role: "tool", tool_call_id: "earlier-research" }),
    );
    expect(JSON.stringify(settlement.context_messages)).not.toContain(nextRecap);
  });

  it("includes enough history to shrink a recap and keeps the current BTW passage only once", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        modelText("No."),
        answerRound(),
        modelText("The vote was close."),
        answerRound(),
        modelText("They disagreed."),
        modelText("The vote failed narrowly."),
        answerRound(),
        modelText("Explanation."),
      ],
    });
    await startHarness({ language, configOverrides: { queryContextTokens: 32_768 } });
    const root = await finishReply({ question: "Did it pass?" });
    const session = { kind: "existing", id: root.session_id };
    await finishReply({ session, question: "Minutes: " + "detail ".repeat(1150) });
    await finishReply({ session, exchange_id: EX_BRANCH_PARENT, question: "Their response?" });
    const result = await runReply({
      question: "Explain this.",
      inline: true,
      session: {
        kind: "new",
        idempotency_key: "close-vote",
        origin: {
          kind: "answer",
          session_id: root.session_id,
          exchange_id: EX_BRANCH_PARENT,
          passage: {
            quote: "They disagreed.",
            context: "Selected paragraph: " + "detail ".repeat(1150),
            section: null,
            occurrence: 1,
          },
        },
      },
    });
    expect(result.snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Explanation." });
    const recaps = language.streamCalls.filter(({ tools }) => !tools.length);
    expect(recaps).toHaveLength(1);
    expect(JSON.stringify(recaps[0]?.messages)).toContain("Minutes:");
    const answer = JSON.stringify(language.streamCalls.at(-1)?.messages);
    expect(answer).toContain("Their response?");
    expect(answer.match(/Selected paragraph:/g)).toHaveLength(1);
  });

  it("can follow up on an exchange whose full saved research is bigger than one recap request", async () => {
    const path = "raw/texts/source.md";
    const rounds = [
      ...[1, 2, 3, 4].map((n) => readRound(`read-${n}`, path)),
      answerRound(),
      modelText("Completed long research."),
      answerRound(),
      modelText("Follow-up answered."),
    ];
    const language = makeScriptedLanguageModel({
      streams: ({ tools }) =>
        tools.length === 0 ? modelText("Prior research reviewed the receipt.") : rounds.shift(),
    });
    await startHarness({ language, configOverrides: { queryContextTokens: 32_768 } });
    await writeVaultFile(id.vault, path, "Receipt: " + "body text ".repeat(830) + "^p0");
    const root = await finishReply({ question: "Review the receipt" });
    const saved = (await readSessionEvents(root.session_id)).at(-1);
    assert(saved?.type === "settlement" && saved.outcome.status === "completed");
    expect(Buffer.byteLength(JSON.stringify(saved.context_messages))).toBeGreaterThan(32_768);
    const offset = language.streamCalls.length;
    const followed = await runReply({
      question: "What did we learn?",
      session: { kind: "existing", id: root.session_id },
    });
    expect(followed.snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Follow-up answered.",
    });
    const recaps = language.streamCalls.slice(offset).filter(({ tools }) => tools.length === 0);
    expect(recaps.length).toBeGreaterThan(1);
    const inputs = recaps.map(({ messages }) => JSON.stringify(messages));
    expect(inputs[0]).toContain("Review the receipt");
    expect(inputs[0]).toContain("read-1");
    expect(inputs[0]).not.toContain("read-4");
    expect(inputs[1]).toContain("Prior research reviewed the receipt.");
    expect(inputs[1]).not.toContain("read-1");
    expect(inputs[1]).toContain("read-3");
    expect(rounds).toHaveLength(0);
  });

  it("fails a truncated recap once and rejects an oversized question without calling the model", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Saved reply."), finishPart("stop")] },
        { kind: "parts", parts: [tokenPart("Incomplete recap"), finishPart("length")] },
      ],
    });
    await startHarness({ language, configOverrides: { queryContextTokens: 32_768 } });
    const root = await finishReply({ question: "First question. " + "old detail ".repeat(740) });
    const earlier = await readSessionEvents(root.session_id);
    const failed = await runReply({
      question: "Follow-up question. " + "new detail ".repeat(740),
      session: { kind: "existing", id: root.session_id },
    });
    expect(failed.snapshots.at(-1)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("couldn't condense"),
    });
    expect((await readSessionEvents(root.session_id)).slice(0, earlier.length)).toEqual(earlier);
    const tooBig = await runReply({ question: "oversized ".repeat(3400) });
    expect(tooBig.snapshots.at(-1)).toMatchObject({
      status: "failed",
      error: expect.stringContaining("couldn't fit"),
    });
    expect(language.streamCalls).toHaveLength(3);
    expect(language.streamCalls[2].tools).toHaveLength(0);
  });

  it("returns reasoning to the model within a reply and keeps it out of the conversation's history", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            { type: "reasoning", text: "Read the alpha article first." },
            toolCallPart(0, "tc-read", "read_document", { path: "wiki/alpha.md" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [
            { type: "reasoning", text: "The article answers it." },
            tokenPart("Alpha answer."),
            finishPart("stop"),
          ],
        },
        answerRound("follow-up-answer"),
        { kind: "parts", parts: [tokenPart("Follow-up answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const first = await runReply({ question: "What is alpha?" });
    expect(first.snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Alpha answer." });
    expect(language.streamCalls[1].messages).toContainEqual(
      expect.objectContaining({
        role: "assistant",
        reasoning_content: "Read the alpha article first.",
      }),
    );
    const sessionId = first.accepted!.session_id;
    const settled = (await readSessionEvents(sessionId))
      .filter((event) => event.type === "settlement")
      .at(-1);
    expect(settled?.context_messages?.length).toBeGreaterThan(0);
    expect(JSON.stringify(settled?.context_messages)).not.toContain("reasoning_content");
    await runReply({ question: "And then?", session: { kind: "existing", id: sessionId } });
    const followUp = JSON.stringify(language.streamCalls[4].messages);
    expect(followUp).toContain("Alpha answer.");
    expect(followUp).not.toContain("Read the alpha article first.");
    expect(followUp).not.toContain("The article answers it.");
  });

  it("streams the full tool loop with exact SSE bytes and records cost", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-list", "list_articles", {
              contains: "Alpha",
              sort: "central",
              page: "1",
            }),
            toolCallPart(1, "tc-query", "query_documents", {
              tags: ["theory"],
              author: "Lenin",
            }),
            toolCallPart(2, "tc-search", "search_content", { query: "capital" }),
            toolCallPart(3, "tc-search-doc", "search_in_document", {
              path: "raw/texts/source.md",
              query: "value",
            }),
            finishPart("tool_calls", "gen-round-1", { cost: 0.01 }),
          ],
        },
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-read-wiki", "read_document", { path: "wiki/alpha.md" }),
            toolCallPart(1, "tc-read-raw", "read_document", { path: "raw/texts/source.md" }),
            toolCallPart(2, "tc-expand", "expand_context", {
              path: "raw/texts/source.md",
              start: "0",
              end: "1",
            }),
            toolCallPart(3, "tc-links", "linked_articles", { path: "wiki/alpha.md" }),
            finishPart("tool_calls", "gen-round-2", { cost: 0.02 }),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Answer."), finishPart("stop", "gen-final", { cost: 0.03 })],
        },
      ],
    });
    const costs = makeCostLookup(new Map());
    await startHarness({ language, costs });

    const { response, text, snapshots } = await runReply({
      question: "Explain value.",
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type") ?? "").toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    expect(text).toContain("event: connected\n");
    expect(text).toContain("event: done\n");
    expect(snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Answer.",
      error: null,
      sources: [
        { type: "query", label: "contains: Alpha, sort: central", round: 1, results: 1 },
        { type: "query", label: "tags: theory, author: Lenin", round: 1, results: 1 },
        {
          type: "search",
          label: "capital",
          scope: "kb",
          round: 1,
          results: 1,
          hits: [{ path: "wiki/alpha.md", title: "Alpha", chunks: [0] }],
        },
        {
          type: "search",
          label: "value",
          scope: "kb",
          path: "raw/texts/source.md",
          title: "Raw Source",
          round: 1,
          results: 2,
          hits: [{ path: "raw/texts/source.md", title: "Raw Source", chunks: [1, 0] }],
        },
        // Links resolves into its pending slot in place; article/raw
        // resolutions re-push at the end (read+expand collapse to one card).
        { type: "links", label: "wiki/alpha.md", title: "Alpha", round: 2, results: 1 },
        {
          type: "article",
          label: "wiki/alpha.md",
          title: "Alpha",
          full: true,
          chunks: 1,
          round: 2,
        },
        {
          type: "raw",
          label: "raw/texts/source.md",
          title: "Raw Source",
          full: false,
          outline: true,
          chunks: 2,
          ranges: [{ start: 0, end: 1 }],
          round: 2,
        },
      ],
    });

    const toolText = (id: string) =>
      String(
        language.streamCalls
          .at(-1)
          ?.messages.find((message) => message.role === "tool" && message.tool_call_id === id)
          ?.content,
      );
    const sourceLabel = "Raw Source — Lenin, 1916 — theoretical\ntags: theory, capital";
    expect(toolText("tc-search-doc")).toContain(sourceLabel);
    expect(toolText("tc-read-raw")).toContain(sourceLabel);
    expect(toolText("tc-expand")).toContain(sourceLabel);
    expect(toolText("tc-search")).toContain("Alpha — article");

    const systemMessage = language.streamCalls[0]?.messages[0];
    if (typeof systemMessage?.content !== "string") throw new Error("system prompt missing");
    expect(systemMessage.content).toContain(
      "Guidance from the owner of this knowledge base:\nAnswer as a historian of the period.",
    );
    const systemPromptHash = promptContentHash(systemMessage.content);
    const replyId = snapshots.at(-1)?.reply_id;
    if (replyId === undefined) throw new Error("reply id missing");
    await expect
      .poll(() =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account.query((d) =>
              d.select({ id: llmCostEvents.id }).from(llmCostEvents),
            );
          }),
        ),
      )
      .toHaveLength(1);
    const recorded = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          events: yield* db.account.query((d) => d.select().from(llmCostEvents)).pipe(Effect.orDie),
          prompts: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(prompts).where(eq(prompts.hash, systemPromptHash))),
          reply: yield* db.account.query((d) =>
            d
              .select()
              .from(replies)
              .where(eq(replies.id, uuid(replyId))),
          ),
        };
      }),
    );
    expect(recorded.events).toHaveLength(1);
    expect(recorded.events[0]).toMatchObject({
      eventType: "query.stream",
      costUsd: "0.060000",
      model: "primary/test-model",
      promptHash: systemPromptHash,
    });
    expect(recorded.prompts).toEqual([
      expect.objectContaining({ hash: systemPromptHash, content: systemMessage.content }),
    ]);
    expect(recorded.reply[0]).toMatchObject({
      status: "completed",
      dispatchedAt: expect.any(Date),
      generationCursor: 11,
      activeGenerationStep: null,
    });
    await expect(
      readFile(
        join(
          currentState().storageRoot,
          "vaults",
          id.vault,
          "operations",
          "replies",
          `${replyId}.json`,
        ),
        "utf8",
      ),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(promptContentHash(recorded.prompts[0]!.content)).toBe(recorded.prompts[0]!.hash);
    expect(costs.lookups).toEqual([]);
  });

  it("keeps branch context fixed, projects its saved notes, and answers each question in the mode it asked for", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Parent answer."), finishPart("stop")] },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Before answer."), finishPart("stop")] },
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("Partial BTW.")],
          errorAfterParts: new ModelProviderError({ message: "provider failure" }),
        },
        ...["First BTW answer.", "Main answer.", "Second BTW answer.", "Continued answer."].flatMap(
          (answer) => [
            answerRound(),
            { kind: "parts" as const, parts: [tokenPart(answer), finishPart("stop")] },
          ],
        ),
      ],
    });
    await startHarness({ language });
    const root = await finishReply({ exchange_id: EX_BRANCH_PARENT, question: "Parent question" });
    await finishReply({
      question: "Before note",
      session: { kind: "existing", id: root.session_id },
    });
    const failed = await finishReply(
      {
        exchange_id: EX_BRANCH_BTW_1,
        question: "First BTW",
        inline: true,
        session: {
          kind: "new",
          idempotency_key: "branch",
          origin: {
            kind: "answer",
            session_id: root.session_id,
            exchange_id: EX_BRANCH_PARENT,
            passage: {
              quote: "answer",
              context: "Parent answer.",
              section: null,
              occurrence: 1,
            },
          },
        },
      },
      "failed",
    );
    const retried = await retryReply(failed.reply_id);
    expect(retried.response.status).toBe(202);
    const child = Schema.decodeUnknownSync(CreateReplyResponse)(JSON.parse(retried.text));
    expect(child.session_id).toBe(failed.session_id);
    expect(replySnapshots((await tailReply(child.reply_id)).text).at(-1)).toMatchObject({
      status: "completed",
      answer: "First BTW answer.",
    });
    expect((await readSessionEvents(child.session_id)).at(-2)).toMatchObject({
      previous_attempt_id: failed.reply_id,
      parent_reply_id: null,
      exchange_id: EX_BRANCH_BTW_1,
    });
    await finishReply({
      question: "Main follow-up",
      session: { kind: "existing", id: root.session_id },
    });
    const second = await finishReply({
      exchange_id: EX_BRANCH_BTW_2,
      question: "Second BTW",
      inline: true,
      session: { kind: "existing", id: child.session_id },
    });
    expect(child.reply_id).not.toBe(second.reply_id);
    expect(child.session_id).not.toBe(root.session_id);
    const dialogue = (messages: readonly LlmMessage[]) =>
      messages.filter((m) => m.role !== "system").map((m) => [m.role, m.content]);
    const branch = [
      ["user", lengthCue("Parent question")],
      ["assistant", "Parent answer."],
      ["user", lengthCue("Before note")],
      ["assistant", "Before answer."],
      ["user", briefCue('Passage:\n> Parent answer.\n\nHighlighted: "answer"\n\nFirst BTW')],
      ["assistant", "First BTW answer."],
    ];
    expect(String(language.streamCalls[6]!.messages[0].content)).toContain("This is a BTW");
    expect(dialogue(language.streamCalls[6]!.messages)).toEqual(branch.slice(0, -1));
    expect(dialogue(language.streamCalls[10]!.messages)).toEqual([
      ...branch,
      ["user", briefCue("Second BTW")],
    ]);
    expect(dialogue(language.streamCalls[8]!.messages)).toEqual([
      ...branch.slice(0, 4),
      ["user", lengthCue("Main follow-up")],
    ]);
    const path = `/vaults/${id.vault}/sessions/${root.session_id}`;
    const saved = Schema.decodeUnknownSync(SessionResponse)(
      await (await getWithToken(path)).json(),
    );
    expect(saved.exchanges.map((exchange) => exchange.answer)).toEqual([
      "Parent answer.",
      "Before answer.",
      "Main answer.",
    ]);
    expect(saved.threads).toHaveLength(1);
    const note = saved.threads[0];
    expect(note.session).toMatchObject({
      id: child.session_id,
      origin: { exchange_id: EX_BRANCH_PARENT },
    });
    assert(note.availability === "available");
    expect(note.exchanges).toMatchObject([
      { exchange_id: EX_BRANCH_BTW_1, reply_id: child.reply_id, answer: "First BTW answer." },
      { exchange_id: EX_BRANCH_BTW_2, reply_id: second.reply_id, answer: "Second BTW answer." },
    ]);
    const markdown = await (
      await fetch(`${currentState().started.url}/v1${path}/export`, {
        method: "POST",
        headers: {
          ...authHeaders(currentState().token),
          "content-type": "application/json",
        },
        body: JSON.stringify({ format: "markdown" }),
      })
    ).text();
    for (const text of [
      "# Parent question",
      "## Main follow-up",
      "## Attached notes",
      "First BTW answer.",
      "Second BTW answer.",
    ])
      expect(markdown).toContain(text);
    await finishReply({
      question: "Continue the thought",
      session: { kind: "existing", id: child.session_id },
    });
    expect(language.streamCalls).toHaveLength(14);
    expect(String(language.streamCalls[12]!.messages[0].content)).not.toContain("This is a BTW");
    expect(dialogue(language.streamCalls[12]!.messages)).toEqual([
      ...branch,
      ["user", briefCue("Second BTW")],
      ["assistant", "Second BTW answer."],
      ["user", lengthCue("Continue the thought")],
    ]);
  });

  it("preloads origin documents with raw frontmatter intact", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("A"), finishPart("stop", "origin-frontmatter")] },
      ],
    });
    await startHarness({ language });

    await runReply({
      question: "Read origin",
      origin_path: "wiki/alpha.md",
    });

    const messages = language.streamCalls[0].messages;
    expect(messages[2]).toMatchObject({ role: "tool" });
    expect(String(messages[2].content)).toContain("---\ntitle: Alpha\n---\nAlpha article body");
  });

  it("tells the model a large document is not searchable yet when it has no search passages", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-read-large", "read_document", { path: "raw/texts/unindexed.md" }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Not yet."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    await writeVaultFile(
      id.vault,
      "raw/texts/unindexed.md",
      `---\ntitle: Unindexed essay\n---\n${"A long essay paragraph. ".repeat(1_000)}`,
    );

    await runReply({ question: "What does the essay argue?" });

    const toolMessage = language.streamCalls[1].messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-read-large",
    );
    const content = String(toolMessage?.content);
    expect(content).toContain("is not searchable yet");
    expect(content).not.toContain("Section outline");
  });

  it("fails an ask on an invalid config.yaml with the reason, before asking the model", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Unused"), finishPart("stop", "unused")] },
      ],
    });
    await startHarness({ language });
    await writeVaultFile(id.vault, "config.yaml", "web_search: sometimes\n");
    const reply = await runReply({ question: "What does the vault say?" });
    expect(reply.snapshots.at(-1)).toMatchObject({
      status: "failed",
      error: expect.stringContaining(
        "This vault's config.yaml is invalid: Expected boolean | null",
      ),
    });
    expect(language.streamCalls).toHaveLength(0);
  });
});
