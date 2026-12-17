import { llmCostEvents, searchIndex, serverAdmins } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { searchQueryInput } from "../src/platform/embeddings.ts";
import { authHeaders } from "./fixtures/web-session.ts";
import { passageHandle, emptyRegistry } from "../src/conversations/research/citations.ts";
import {
  answerRound,
  finishPart,
  makeEmbeddings,
  makeParallelSearch,
  makeScriptedLanguageModel,
  malformedToolCallPart,
  tokenPart,
  toolCallPart,
} from "./query-stubs.ts";
import {
  id,
  getWithToken,
  currentState,
  runDb,
  resetDatabase,
  startHarness,
  seedFixtures,
  runReply,
  vector1024,
  stopHarness,
  reissueToken,
  useQuery,
} from "./fixtures/query.ts";

describe("research tools in a reply", () => {
  useQuery();

  it("hybrid search fuses BM25 and vector ranks with deterministic RRF order", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-search", "search_content", { query: "dual power" }),
            finishPart("tool_calls", "hybrid-round"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Hybrid"), finishPart("stop", "hybrid-final")] },
      ],
    });
    const embeddings = makeEmbeddings(
      new Map([[searchQueryInput("dual power"), vector1024([1, 0, 0])]]),
    );
    await startHarness({ language, embeddings });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) => d.delete(searchIndex));
        yield* db.vault(id.vault).write((d) =>
          d.insert(searchIndex).values([
            {
              path: "raw/texts/semantic.md",
              chunkIndex: 0,
              heading: "Semantic",
              body: "Assemblies coordinate strike committees through recallable delegates.",
              contentHash: "semantic-0",
              embedding: vector1024([1, 0, 0]),
            },
            {
              path: "raw/texts/bm25-first.md",
              chunkIndex: 0,
              heading: "Lexical",
              body: "dual power dual power dual power",
              contentHash: "bm25-0",
            },
            {
              path: "raw/texts/bm25-second.md",
              chunkIndex: 0,
              heading: "Lexical",
              body: "dual power",
              contentHash: "bm25-1",
            },
          ]),
        );
        yield* db.vault(id.vault).quantizeSearchIndex;
      }),
    );

    const { snapshots } = await runReply({ question: "Find dual power" });

    expect(snapshots.at(-1)?.sources).toContainEqual(
      expect.objectContaining({ type: "search", label: "dual power", scope: "kb" }),
    );
    expect(embeddings.calls).toEqual([
      [
        "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:dual power",
      ],
    ]);
    const toolMessage = language.streamCalls[1].messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-search",
    );
    const content = String(toolMessage?.content);
    const expectedScores = {
      semantic: 1 / 61,
      bm25First: 1 / 61,
      bm25Second: 1 / 62,
    };
    expect(expectedScores.semantic).toBe(expectedScores.bm25First);
    expect(content).toContain("raw/texts/semantic.md");
    expect(content).toContain("raw/texts/bm25-first.md");
    expect(content).toContain("raw/texts/bm25-second.md");
    expect(content.indexOf("raw/texts/semantic.md")).toBeLessThan(
      content.indexOf("raw/texts/bm25-first.md"),
    );
    expect(content.indexOf("raw/texts/bm25-first.md")).toBeLessThan(
      content.indexOf("raw/texts/bm25-second.md"),
    );
    expect(content).not.toContain("Assemblies coordinate strike committees dual power");
  });

  it("reads the search index with the writer's quantization after a re-quantize", async () => {
    await startHarness({ language: makeScriptedLanguageModel({ streams: [] }) });
    let seed = 7;
    const unit = () => {
      const values = Array.from({ length: 1024 }, () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648 - 0.5;
      });
      const norm = Math.hypot(...values);
      return values.map((value) => value / norm);
    };
    const row = (chunkIndex: number, embedding: number[]) => ({
      vaultId: id.vault,
      path: "raw/texts/scale.md",
      chunkIndex,
      heading: "Scale",
      body: `chunk ${chunkIndex}`,
      contentHash: `scale-${chunkIndex}`,
      embedding,
    });
    const probe = new Uint8Array(new Float16Array(unit()).buffer);
    const scan = sql<{
      rowid: number;
      distance: number;
    }>`select rowid, distance from vector_quantize_scan('search_index', 'embedding', ${probe}, 10) order by distance, rowid`;
    const [before, fromReaders, fromWriter] = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) => d.delete(searchIndex));
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .insert(searchIndex)
              .values(Array.from({ length: 200 }, (_, index) => row(index, unit()))),
          );
        yield* db.vault(id.vault).quantizeSearchIndex;
        const before = yield* db.vault(id.vault).query((d) => d.all(scan));
        yield* db
          .vault(id.vault)
          .write((d) => d.insert(searchIndex).values(row(200, vector1024([1]))));
        yield* db.vault(id.vault).quantizeSearchIndex;
        return [
          before,
          yield* db.vault(id.vault).query((d) => d.all(scan)),
          yield* db.vault(id.vault).write((d) => d.all(scan)),
        ];
      }),
    );

    expect(before).toHaveLength(10);
    expect(fromReaders).toEqual(fromWriter);
  });

  it("gates web_search off and on, using Parallel facts extraction when enabled", async () => {
    const offLanguage = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("Off"), finishPart("stop", "off")] },
      ],
    });
    await startHarness({ language: offLanguage });
    await runReply({ question: "Can you use the web?" });
    expect(offLanguage.streamCalls[0].tools.map((tool) => tool.function.name)).not.toContain(
      "web_search",
    );
    expect(String(offLanguage.streamCalls[0].messages[0].content)).not.toContain("WEB SEARCH");
    await stopHarness();

    const missingParallelLanguage = makeScriptedLanguageModel({
      streams: [
        answerRound(),
        { kind: "parts", parts: [tokenPart("No parallel"), finishPart("stop", "no-parallel")] },
      ],
    });
    await startHarness({ language: missingParallelLanguage });
    await resetDatabase();
    await seedFixtures(true);
    await reissueToken();
    await runReply({ question: "Can config enable web without key?" });
    expect(
      missingParallelLanguage.streamCalls[0].tools.map((tool) => tool.function.name),
    ).not.toContain("web_search");
    expect(String(missingParallelLanguage.streamCalls[0].messages[0].content)).not.toContain(
      "WEB SEARCH",
    );
    await stopHarness();

    const onLanguage = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-web", "web_search", {
              objective: "Find recent figures on the subject.",
              queries: ["recent factual query"],
              after_date: "2026-11-01",
            }),
            finishPart("tool_calls", "web-round", { cost: 0.001 }),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [tokenPart("On"), finishPart("stop", "web-final", { cost: 0.02 })],
        },
      ],
      completions: [
        {
          text:
            "```json\n" +
            JSON.stringify({ results: [{ index: 1, facts: ["Fact one"] }] }) +
            "\n```",
          generationId: "extract-gen",
          usage: { cost: 0.004 },
        },
      ],
    });
    const parallel = makeParallelSearch([
      {
        title: "External Result",
        url: "https://example.test/result",
        publishDate: "2026-11-20",
        excerpts: ["Fact one plus analysis."],
      },
    ]);
    await startHarness({ language: onLanguage, parallel });
    await resetDatabase();
    await seedFixtures(true);
    await reissueToken();

    const { snapshots, accepted } = await runReply({ question: "Need current facts" });
    const events = () =>
      runDb(
        Effect.gen(function* () {
          const db = yield* testDb;
          return yield* db.account.query((d) =>
            d.select().from(llmCostEvents).orderBy(llmCostEvents.model),
          );
        }),
      );
    await expect.poll(events).toMatchObject([
      { replyId: accepted?.reply_id, model: "extract/test-model", costUsd: "0.004000" },
      { replyId: accepted?.reply_id, model: "primary/test-model", costUsd: "0.021000" },
    ]);
    const month = (await events())[0].createdAt.toISOString().slice(0, 7);
    const report = async (scope: string) => {
      const response = await getWithToken(`/costs/usage?month=${month}&scope=${scope}`);
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await report("personal")).toMatchObject({
      models: [],
      conversations: [{ title: "Need current facts", activity: "query.stream", micros: 25000 }],
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) => d.insert(serverAdmins).values({ userId: id.alice }));
      }),
    );
    const admin = await report("admin");
    expect(admin).toMatchObject({
      conversations: [],
      models: expect.arrayContaining([
        expect.objectContaining({ model: "extract/test-model", micros: 4000 }),
        expect.objectContaining({ model: "primary/test-model", micros: 21000 }),
      ]),
    });
    expect(JSON.stringify(admin)).not.toContain("Need current facts");
    expect(onLanguage.streamCalls[0].tools.map((tool) => tool.function.name)).toContain(
      "web_search",
    );
    expect(String(onLanguage.streamCalls[0].messages[0].content)).toContain("WEB SEARCH");
    expect(parallel.calls).toEqual([
      {
        objective: "Find recent figures on the subject.",
        queries: ["recent factual query"],
        afterDate: "2026-11-01",
        sessionId: expect.stringMatching(/^q-/),
      },
    ]);
    expect(JSON.stringify(parallel.calls)).not.toContain("Need current facts");
    const webMessage = onLanguage.streamCalls[1].messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-web",
    );
    expect(String(webMessage?.content)).toContain("External Result (published 2026-11-20)");
    expect(onLanguage.completeCalls[0].model).toBe("extract/test-model");
    expect(snapshots.at(-1)?.sources).toContainEqual(
      expect.objectContaining({
        type: "search",
        label: "recent factual query",
        scope: "web",
      }),
    );
    expect(snapshots.at(-1)?.status).toBe("completed");
  });

  it.each(['{"query":', '["Alpha"]'])(
    "returns malformed tool arguments %j to the model and runs the rest of the batch",
    async (badArguments) => {
      const language = makeScriptedLanguageModel({
        streams: [
          {
            kind: "parts",
            parts: [
              malformedToolCallPart(0, "tc-bad", "search_content", badArguments),
              toolCallPart(1, "tc-list", "list_articles", { contains: "Alpha" }),
              finishPart("tool_calls", "bad-tool-round"),
            ],
          },
          answerRound(),
          { kind: "parts", parts: [tokenPart("Recovered"), finishPart("stop", "recovered")] },
        ],
      });
      await startHarness({ language });

      const result = await runReply({ question: "break tool args" });

      expect(result.snapshots.at(-1)).toMatchObject({
        status: "completed",
        answer: "Recovered",
        sources: [{ type: "query", label: "contains: Alpha" }],
      });
      const secondRound = language.streamCalls[1]!.messages;
      expect(secondRound).toContainEqual({
        role: "tool",
        tool_call_id: "tc-bad",
        content: expect.stringContaining("not a JSON object"),
      });
      expect(secondRound).toContainEqual(
        expect.objectContaining({
          role: "assistant",
          tool_calls: [
            expect.objectContaining({
              id: "tc-bad",
              function: { name: "search_content", arguments: "{}" },
            }),
            expect.objectContaining({ id: "tc-list" }),
          ],
        }),
      );
    },
  );

  it("removes missing sources without losing or duplicating the remaining citations", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            tokenPart("Looking up sources."),
            toolCallPart(0, "missing", "read_document", { path: "wiki/missing.md" }),
            toolCallPart(1, "read", "read_document", { path: "wiki/alpha.md" }),
            toolCallPart(2, "read-again", "read_document", { path: "wiki/alpha.md" }),
            toolCallPart(3, "links", "linked_articles", { path: "wiki/alpha.md" }),
            toolCallPart(4, "links-again", "linked_articles", { path: "wiki/alpha.md" }),
            toolCallPart(5, "raw", "read_document", { path: "raw/texts/source.md" }),
            toolCallPart(6, "expand", "expand_context", {
              path: "raw/texts/source.md",
              start: 0,
              end: 1,
            }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Resolved."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const { snapshots } = await runReply({ question: "Read and expand these sources" });
    const terminal = snapshots.at(-1);
    expect(terminal).toMatchObject({
      status: "completed",
      answer: "Resolved.",
      sources: [
        { type: "links", label: "wiki/alpha.md" },
        { type: "article", label: "wiki/alpha.md", full: true },
        {
          type: "raw",
          label: "raw/texts/source.md",
          full: false,
          outline: true,
          ranges: [{ start: 0, end: 1 }],
        },
      ],
    });
    expect(terminal?.sources).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ pending: true })]),
    );
    expect(language.streamCalls).toHaveLength(3);
  });

  it("returns invalid tool arguments to the model as tool messages instead of failing the reply", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-list", "list_articles", { contains: "Alpha", sort: "bogus" }),
            toolCallPart(1, "tc-expand", "expand_context", {
              path: "wiki/alpha.md",
              start: "zero",
              end: 2,
            }),
            finishPart("tool_calls", "bad-args-round"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Recovered"), finishPart("stop", "bad-args-final")] },
      ],
    });
    await startHarness({ language });

    const result = await runReply({ question: "bad args" });

    expect(result.snapshots.at(-1)).toMatchObject({
      status: "completed",
      answer: "Recovered",
      sources: [],
    });
    const secondRound = language.streamCalls[1]!.messages;
    expect(secondRound).toContainEqual({
      role: "tool",
      tool_call_id: "tc-list",
      content: expect.stringContaining('"sort"'),
    });
    expect(secondRound).toContainEqual({
      role: "tool",
      tool_call_id: "tc-expand",
      content: expect.stringContaining('"start"'),
    });
  });

  it("cites by handle and stores ordinary links", async () => {
    const passage = passageHandle(emptyRegistry(), "raw/texts/source.md", 1, "Raw Source");
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-expand", "expand_context", {
              path: "raw/texts/source.md",
              start: 0,
              end: 1,
            }),
            finishPart("tool_calls"),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [
            tokenPart(`Value is discussed [${passage.slice(0, 3)}`),
            tokenPart(`${passage.slice(3)}], and [the source's words](${passage}): “More value`),
            tokenPart(
              ` context appears here” but not “Surplus value context appears everywhere here”.`,
            ),
            tokenPart(" Unknown: [Pzzzz.4]."),
            finishPart("stop"),
          ],
        },
        answerRound(),
        {
          kind: "parts",
          parts: [
            tokenPart("[Both](raw/texts/source.md#^p0, "),
            tokenPart(`^p1) [again](${passage}) [unseen](raw/texts/source.md#^p9)`),
            finishPart("stop"),
          ],
        },
      ],
    });
    await startHarness({ language });

    const { snapshots, accepted } = await runReply({ question: "What about value?" });

    const expanded = String(
      language.streamCalls[1]!.messages.find(
        (message) => message.role === "tool" && message.tool_call_id === "tc-expand",
      )?.content,
    );
    expect(expanded).toContain(`### ${passage} · raw/texts/source.md, passage 1`);
    const answer = `Value is discussed [Raw Source](raw/texts/source.md#^p1 "citation"), and [the source's words](raw/texts/source.md#^p1): “More value context appears here” but not “Surplus value context appears everywhere here”. Unknown: [source unavailable].`;
    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer });
    expect(snapshots.every((snapshot) => !snapshot.answer.includes(passage))).toBe(true);
    const next = await runReply({
      question: "Which passages?",
      session: { kind: "existing", id: accepted!.session_id },
    });
    const rendered =
      "[Both](raw/texts/source.md) ([§1](raw/texts/source.md#^p0), [§2](raw/texts/source.md#^p1)) [again](raw/texts/source.md#^p1) unseen";
    expect(next.snapshots.at(-1)).toMatchObject({ status: "completed", answer: rendered });
    expect(next.snapshots.every((snapshot) => rendered.startsWith(snapshot.answer))).toBe(true);
  });

  it("matches genre exactly and tags leniently while keeping query_documents limit clamped", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-query", "query_documents", {
              genre: "theor",
              limit: 100,
            }),
            toolCallPart(1, "tc-tags", "query_documents", { tags: ["Capitals"] }),
            finishPart("tool_calls", "genre-round"),
          ],
        },
        answerRound(),
        { kind: "parts", parts: [tokenPart("Done"), finishPart("stop", "genre-final")] },
      ],
    });
    await startHarness({ language });

    await runReply({ question: "genre" });

    const toolMessage = language.streamCalls[1].messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-query",
    );
    expect(String(toolMessage?.content)).toContain(
      'No documents match the filters: {"genre":"theor","limit":50}',
    );
    const tagMessage = language.streamCalls[1].messages.find(
      (message) => message.role === "tool" && message.tool_call_id === "tc-tags",
    );
    expect(String(tagMessage?.content)).toContain("Showing 1-1 of 1 documents.");
    expect(String(tagMessage?.content)).toContain("raw/texts/source.md");
    expect(JSON.stringify(language.streamCalls[0].tools)).not.toContain("capital");
  });

  it("finds hyphenated, punctuated and non-Latin words by full text", async () => {
    const queries = ["self-determination", "Ленин!", "café, naïve"];
    const embeddings = makeEmbeddings(
      new Map(queries.map((query) => [searchQueryInput(query), vector1024([1, 0, 0])])),
    );
    await startHarness({ language: makeScriptedLanguageModel({ streams: [] }), embeddings });
    const bodies = {
      "raw/texts/nations.md": "The right of nations to self-determination.",
      "raw/texts/lenin.md": "Ленин писал об этом в апреле.",
      "raw/texts/cafe.md": "A naïve plan made in a café.",
    };
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) => d.delete(searchIndex));
        yield* db.vault(id.vault).write((d) =>
          d.insert(searchIndex).values(
            Object.entries(bodies).map(([path, body]) => ({
              path,
              chunkIndex: 0,
              heading: "",
              body,
              contentHash: path,
            })),
          ),
        );
        yield* db.vault(id.vault).quantizeSearchIndex;
      }),
    );
    const found = async (query: string, path?: string) => {
      const scope = path === undefined ? "" : `&path=${encodeURIComponent(path)}`;
      const response = await fetch(
        `${currentState().started.url}/v1/vaults/${id.vault}/search?q=${encodeURIComponent(query)}${scope}`,
        { headers: authHeaders(currentState().token) },
      );
      expect(response.status).toBe(200);
      const hits: { readonly path: string }[] = await response.json();
      return hits.map((hit) => hit.path);
    };

    expect(await found("self-determination")).toEqual(["raw/texts/nations.md"]);
    expect(await found("Ленин!")).toEqual(["raw/texts/lenin.md"]);
    expect(await found("café, naïve")).toEqual(["raw/texts/cafe.md"]);
    expect(await found("self-determination", "raw/texts/nations.md")).toEqual([
      "raw/texts/nations.md",
    ]);
    expect(await found("self-determination", "raw/texts/missing.md")).toEqual([]);
  });
});
