import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  authCodes,
  backlinks,
  llmCostEvents,
  prompts,
  replies,
  searchIndex,
  topics,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
  AccountDatabase,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import {
  CreateReplyRequest,
  CreateReplyResponse,
  Email,
  SessionId,
  SessionResponse,
  ShareOverview,
  Uuid,
} from "@great-minds/domain";
import { and, eq, sql } from "drizzle-orm";
import { Deferred, Effect, Layer, Option, Redacted, Result, Schema, Stream } from "effect";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import { makeAppLayer } from "../src/app-layer.ts";
import { ClockService, makeTestClock } from "../src/clock.ts";
import { AppConfig, type AppConfigShape } from "../src/config.ts";
import { promptContentHash } from "../src/crypto.ts";
import { StructuredLogger, StructuredLoggerLive } from "../src/logging.ts";
import {
  ModelProviderError,
  parseChatStream,
  type LlmAssistantToolCall,
  type LlmMessage,
} from "../src/llm.ts";
import { searchQueryInput } from "../src/embeddings.ts";
import { ParallelSearchService } from "../src/parallel.ts";
import { sanitizedStreamError, truncatedAnswerError } from "../src/query.ts";
import { makeTestMailer } from "../src/mailer.ts";
import { RepliesService, ReplyWorkflow } from "../src/replies.ts";
import { startServer } from "../src/server.ts";
import { SessionsService } from "../src/sessions.ts";
import { ReplyAdmission } from "../src/conversation-history/admission.ts";
import { ReplySettlement } from "../src/conversation-history/settlement.ts";
import { completion } from "./fixtures/conversation-history.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { parseHistory } from "../src/conversation-history/history.ts";
import type { HistoryStoreShape } from "../src/conversation-history/store.ts";
import { storageBackendError } from "../src/storage/object-store.ts";
import {
  replyHistoryTestDatabaseUrl,
  resetWorkflowQueue,
} from "./fixtures/reply-history-database.ts";
import { TestWorkflowEngineLive } from "./fixtures/workflow-engine.ts";
import { seedSources } from "./fixtures/source-documents.ts";
import { WebSessionService } from "../src/web-sessions.ts";
import { authHeaders, issueSession, mcpKey } from "./fixtures/web-session.ts";
import {
  finishPart,
  makeEmbeddings,
  makeCostLookup,
  makeDisabledParallelSearch,
  makeParallelSearch,
  makeScriptedLanguageModel,
  malformedToolCallPart,
  retryableModelError,
  tokenPart,
  toolCallPart,
} from "./query-stubs.ts";

const initialTime = new Date("2026-07-10T12:00:00.000Z");
const uuid = Schema.decodeUnknownSync(Uuid);

const id = {
  alice: uuid("00000000-0000-4000-8000-000000020001"),
  bob: uuid("00000000-0000-4000-8000-000000020002"),
  vault: uuid("00000000-0000-4000-8000-000000020101"),
  topicAlpha: uuid("00000000-0000-4000-8000-000000020301"),
  topicBeta: uuid("00000000-0000-4000-8000-000000020302"),
  articleAlpha: uuid("00000000-0000-4000-8000-000000020401"),
  articleBeta: uuid("00000000-0000-4000-8000-000000020402"),
  source: uuid("00000000-0000-4000-8000-000000020501"),
} as const;

const EX_ACCEPTED_ONCE = "00000000-0000-4000-8000-000000000302";
const EX_ANCHORED = "00000000-0000-4000-8000-000000000303";
const EX_FAILED = "00000000-0000-4000-8000-00000000030a";
const EX_RETRY = "00000000-0000-4000-8000-00000000030b";
const EX_BRANCH_PARENT = "00000000-0000-4000-8000-00000000030f";
const EX_BRANCH_BTW_1 = "00000000-0000-4000-8000-000000000310";
const EX_BRANCH_BTW_2 = "00000000-0000-4000-8000-000000000311";

type TestServices =
  | AppConfig
  | AccountDatabase
  | VaultFiles
  | ClockService
  | RepliesService
  | ReplyAdmission
  | ReplySettlement
  | SessionsService
  | StructuredLogger
  | WebSessionService
  | WorkflowEngine.WorkflowEngine;

type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly storageRoot: string;
  readonly token: string;
};

type HarnessOptions = {
  readonly language: ReturnType<typeof makeScriptedLanguageModel>;
  readonly embeddings?: ReturnType<typeof makeEmbeddings>;
  readonly costs?: ReturnType<typeof makeCostLookup>;
  readonly parallel?: ReturnType<typeof makeParallelSearch>;
  readonly parallelLayer?: ReturnType<typeof makeDisabledParallelSearch>;
  readonly historyStore?: (histories: HistoryStoreShape) => HistoryStoreShape;
  readonly logger?: Layer.Layer<StructuredLogger>;
  readonly configOverrides?: Partial<
    Pick<AppConfigShape, "openRouterApiKey" | "queryModel" | "queryFallbackModels">
  >;
};

let state: TestState | undefined;

const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

const databaseUrl = () => replyHistoryTestDatabaseUrl;

const testConfig = (
  url: string,
  dataDir: string,
  overrides: Partial<
    Pick<AppConfigShape, "openRouterApiKey" | "queryModel" | "queryFallbackModels">
  > = {},
): AppConfigShape => ({
  databaseUrl: Redacted.make(url),
  jwtSecret: Redacted.make("integration-test-jwt-secret"),
  authCodeExpiryMinutes: 10,
  signInMethods: new Set(["passkey", "email"] as const),
  oidc: Option.none(),
  webauthnRpId: "localhost",
  webauthnOrigins: ["http://localhost:5173"],
  webauthnRpName: "Great Minds",
  resendApiKey: Option.none(),
  resendFromEmail: Option.none(),
  dataDir,
  storage: { kind: "local" },
  openRouterApiKey: overrides.openRouterApiKey ?? Option.some(Redacted.make("test-openrouter-key")),
  openRouterApiUrl: "https://openrouter.ai/api/v1",
  providers: new Map(),
  modelPrices: new Map(),
  parallelApiKey: Option.some(Redacted.make("test-parallel-key")),
  parallelSearchUrl: "https://api.parallel.ai/v1beta/search",
  queryModel: overrides.queryModel ?? "primary/test-model",
  queryFallbackModels: overrides.queryFallbackModels ?? ["fallback/test-model"],
  extractModel: "extract/test-model",
  mapModel: "map/test-model",
  reduceModel: "reduce/test-model",
  renderModel: "render/test-model",
  queryTemperature: Option.some(0.3),
  extractTemperature: Option.some(0.2),
  mapTemperature: Option.some(0),
  reduceTemperature: Option.none(),
  renderTemperature: Option.none(),
  renderReasoningEffort: Option.none(),
  queryReasoningEffort: Option.none(),
  extractReasoningEffort: Option.none(),
  mapReasoningEffort: Option.none(),
  reduceReasoningEffort: Option.none(),
  compileEnrichConcurrency: 1,
  compileWriteConcurrency: 1,
  compileDeriveRelatedLimit: 20,
  compileEmbedConcurrency: 1,
  pipelineConcurrency: 1,
  embeddingModel: "embedding/test-model",
  embeddingProviders: [],
  embeddingRequestChars: 40_000,
  embeddingTimeoutSeconds: 300,
  corsOrigins: ["http://localhost:5173"],
  publicWebUrl: new URL("http://localhost:5173"),
  webDir: Option.none(),
  typstBinary: "typst",
  clientIpHeader: Option.none(),
  allowPrivateUrlFetch: false,
  serverHost: "127.0.0.1",
  serverPort: 0,
});

const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(llmCostEvents)).pipe(Effect.orDie);
      yield* db.reset;
    }),
  );

const writeVaultFile = async (vaultId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "vaults", vaultId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

const writeUserFile = async (userId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "users", userId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

const issueToken = (userId: Uuid) => runDb(issueSession(userId));

const insertUser = (userId: Uuid, email: string) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account
        .write((d) =>
          d.insert(users).values({
            id: userId,
            email: Email.make(email),
            createdAt: initialTime,
            sponsored: true,
          }),
        )
        .pipe(Effect.orDie);
    }),
  );

const startHarness = async (options: HarnessOptions) => {
  await resetWorkflowQueue();
  const clock = makeTestClock(initialTime);
  const storageRoot = await mkdtemp(join(tmpdir(), "great-minds-query-storage-"));
  const configLayer = Layer.succeed(
    AppConfig,
    testConfig(databaseUrl(), storageRoot, options.configOverrides),
  );
  const costs = options.costs ?? makeCostLookup(new Map());
  const embeddings =
    options.embeddings ??
    makeEmbeddings(
      new Map([
        [searchQueryInput("capital"), vector1024([1, 0, 0])],
        [searchQueryInput("value"), vector1024([1, 0, 0])],
      ]),
    );
  const decorateHistory = options.historyStore;
  const appLayer = makeAppLayer({
    workflowEngine: TestWorkflowEngineLive,
    config: configLayer,
    clock: clock.layer,
    mailer: makeTestMailer().layer,
    logger: options.logger ?? StructuredLoggerLive,
    languageModel: options.language.layer,
    embeddings: embeddings.layer,
    costLookup: costs.layer,
    parallelSearch:
      options.parallel?.layer ?? options.parallelLayer ?? makeDisabledParallelSearch(),
    ...(decorateHistory === undefined ? {} : { decorateHistory }),
  });
  const started = await startServer({ layer: appLayer, host: "127.0.0.1", port: 0 });
  state = { started, storageRoot, token: "" };
  await resetDatabase();
  await seedFixtures(false);
  state = { started, storageRoot, token: await issueToken(id.alice) };
  return { started, storageRoot, token: state.token, costs, embeddings };
};

const startLiveHarness = async () => {
  await resetWorkflowQueue();
  const key = process.env.OPENROUTER_API_KEY;
  if (key === undefined || key.length === 0) {
    throw new Error("OPENROUTER_API_KEY is required when RUN_LIVE_LLM_SMOKE=1");
  }
  const clock = makeTestClock(initialTime);
  const storageRoot = await mkdtemp(join(tmpdir(), "great-minds-query-live-storage-"));
  const configLayer = Layer.succeed(
    AppConfig,
    testConfig(databaseUrl(), storageRoot, {
      openRouterApiKey: Option.some(Redacted.make(key)),
      queryModel: process.env.RUN_LIVE_LLM_MODEL ?? "openai/gpt-4o-mini",
      queryFallbackModels: [],
    }),
  );
  const appLayer = makeAppLayer({
    workflowEngine: TestWorkflowEngineLive,
    config: configLayer,
    clock: clock.layer,
    mailer: makeTestMailer().layer,
    logger: StructuredLoggerLive,
    parallelSearch: makeDisabledParallelSearch(),
  });
  const started = await startServer({ layer: appLayer, host: "127.0.0.1", port: 0 });
  state = { started, storageRoot, token: "" };
  await resetDatabase();
  await seedFixtures(false);
  state = { started, storageRoot, token: await issueToken(id.alice) };
};

const seedFixtures = async (webSearch: boolean) => {
  await runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account
        .write((d) =>
          d.insert(users).values({
            id: id.alice,
            email: Email.make("alice-query@example.com"),
            createdAt: initialTime,
            sponsored: true,
          }),
        )
        .pipe(Effect.orDie);
      yield* db.vault(id.vault).transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.insert(vaults).values({
            id: id.vault,
            name: "Query Vault",
            ownerId: id.alice,
            createdAt: initialTime,
          });
          yield* tx.insert(vaultMemberships).values({
            id: uuid("00000000-0000-4000-8000-000000020701"),
            vaultId: id.vault,
            userId: id.alice,
            role: "EDITOR",
          });
        }),
      );
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(topics).values([
            {
              topicId: id.topicAlpha,
              vaultId: id.vault,
              slug: "alpha",
              title: "Alpha",
              description: "Alpha topic",
              articleStatus: "rendered",
            },
            {
              topicId: id.topicBeta,
              vaultId: id.vault,
              slug: "beta",
              title: "Beta",
              description: "Beta topic",
              articleStatus: "rendered",
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(wikiArticles).values([
            {
              id: id.articleAlpha,
              vaultId: id.vault,
              topicId: id.topicAlpha,
              filePath: "wiki/alpha.md",
              fileHash: "wiki-alpha-file",
              bodyHash: "wiki-alpha-body",
              title: "Alpha",
              precis: "Alpha precis about capital and value.",
              tags: ["theory"],
            },
            {
              id: id.articleBeta,
              vaultId: id.vault,
              topicId: id.topicBeta,
              filePath: "wiki/beta.md",
              fileHash: "wiki-beta-file",
              bodyHash: "wiki-beta-body",
              title: "Beta",
              precis: "Beta precis.",
              tags: [],
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(backlinks).values([
            { sourceArticleId: id.articleAlpha, targetArticleId: id.articleBeta },
            { sourceArticleId: id.articleBeta, targetArticleId: id.articleAlpha },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .transaction((tx) =>
          seedSources(tx, {
            id: id.source,
            vaultId: id.vault,
            filePath: "raw/texts/source.md",
            fileHash: "source-file",
            bodyHash: "source-body",
            sourceType: "document",
            title: "Raw Source",
            author: "Lenin",
            publishedDate: "1916",
            genre: "theoretical",
            tags: ["theory", "capital"],
          }),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(searchIndex).values([
            {
              vaultId: id.vault,
              path: "wiki/alpha.md",
              chunkIndex: 0,
              heading: "Alpha heading",
              body: "Capital appears in the alpha article.",
              contentHash: "alpha-0",
            },
            {
              vaultId: id.vault,
              path: "raw/texts/source.md",
              chunkIndex: 0,
              heading: "Raw heading",
              body: "Value appears in the raw source.",
              contentHash: "raw-0",
            },
            {
              vaultId: id.vault,
              path: "raw/texts/source.md",
              chunkIndex: 1,
              heading: "Raw heading",
              body: "More value context appears here.",
              contentHash: "raw-1",
            },
          ]),
        )
        .pipe(Effect.orDie);
    }),
  );
  await writeVaultFile(
    id.vault,
    "config.yaml",
    `name: Query Vault\nthematic_hint: Prefer source-grounded answers.\nkinds:\n  - person\n  - concept\nweb_search: ${webSearch ? "true" : "false"}\n`,
  );
  await writeVaultFile(
    id.vault,
    "wiki/alpha.md",
    "---\ntitle: Alpha\n---\nAlpha article body with capital.",
  );
  await writeVaultFile(
    id.vault,
    "raw/texts/source.md",
    "---\ntitle: Raw Source\n---\n" + "Long raw source text. ".repeat(1200),
  );
};

const api = async (path: string, body: unknown) => {
  return await apiWithToken(path, body, currentState().token);
};

const apiWithToken = async (path: string, body: unknown, token: string) => {
  const payload =
    path.endsWith("/replies") && typeof body === "object" && body !== null && !Array.isArray(body)
      ? { reply_id: crypto.randomUUID(), ...body }
      : body;
  const response = await fetch(`${currentState().started.url}/v1${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...authHeaders(token),
    },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  return { response, text };
};

type ReplySnapshot = {
  readonly reply_id: string;
  readonly status: "admitting" | "running" | "settling" | "completed" | "failed" | "stopped";
  readonly answer: string;
  readonly sources: readonly Record<string, unknown>[];
  readonly error: string | null;
  readonly version: number;
};

const replySnapshots = (text: string): ReplySnapshot[] =>
  text.split("\n\n").flatMap((block) => {
    const lines = block.split("\n");
    const event =
      lines
        .find((line) => line.startsWith("event:"))
        ?.slice(6)
        .trimStart() ?? "message";
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    return event === "message" && data.length > 0 ? [JSON.parse(data) as ReplySnapshot] : [];
  });

const runReply = async (body: Record<string, unknown>) => {
  const created = await api(repliesPath, {
    exchange_id: crypto.randomUUID(),
    session: { kind: "new", idempotency_key: crypto.randomUUID() },
    ...body,
  });
  if (created.response.status !== 202) {
    return { ...created, accepted: undefined, snapshots: [] as ReplySnapshot[] };
  }
  const accepted = Schema.decodeUnknownSync(CreateReplyResponse)(JSON.parse(created.text));
  const streamed = await tailReply(accepted.reply_id);
  return { ...streamed, accepted, snapshots: replySnapshots(streamed.text) };
};

const finishReply = async (
  body: Record<string, unknown>,
  status: ReplySnapshot["status"] = "completed",
) => {
  const result = await runReply(body);
  expect(result.snapshots.at(-1)).toMatchObject({ status });
  assert(result.accepted);
  return result.accepted;
};

const tailReply = async (replyId: string) => {
  const response = await fetch(
    `${currentState().started.url}/v1/vaults/${id.vault}/replies/${replyId}/stream`,
    {
      headers: {
        accept: "text/event-stream",
        ...authHeaders(currentState().token),
      },
    },
  );
  const text = await response.text();
  return { response, text };
};

const retryReply = async (replyId: string, nextReplyId = crypto.randomUUID()) => {
  const response = await fetch(
    `${currentState().started.url}/v1/vaults/${id.vault}/replies/${replyId}/retry`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...authHeaders(currentState().token),
      },
      body: JSON.stringify({ reply_id: nextReplyId }),
    },
  );
  const text = await response.text();
  return { response, text };
};

const readSessionEvents = async (sessionId: string) => {
  const content = await readFile(
    join(currentState().storageRoot, "users", id.alice, "conversations", `${sessionId}.jsonl`),
    "utf8",
  );
  const parsed = parseHistory(SessionId.make(sessionId), new TextEncoder().encode(content));
  if (Result.isFailure(parsed)) throw parsed.failure;
  return parsed.success.records;
};

const getWithToken = (path: string) =>
  fetch(`${currentState().started.url}/v1${path}`, {
    headers: authHeaders(currentState().token),
  });

type OriginReadHit = {
  readonly index: number;
  readonly call: LlmAssistantToolCall;
};

const originReadHits = (messages: readonly LlmMessage[]): readonly OriginReadHit[] => {
  const hits: OriginReadHit[] = [];
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant") {
      continue;
    }
    for (const call of message.tool_calls ?? []) {
      if (call.function.name === "read_document") {
        hits.push({ index, call });
      }
    }
  }
  return hits;
};

const vector1024 = (head: readonly number[]) => [
  ...head,
  ...Array.from({ length: 1024 - head.length }, () => 0),
];

const repliesPath = `/vaults/${id.vault}/replies`;

afterEach(async () => {
  if (state !== undefined) {
    const root = state.storageRoot;
    await state.started.close();
    await rm(root, { recursive: true, force: true });
    state = undefined;
  }
});

const lengthCue = (question: string) =>
  `${question}\n\n(Match the length to what this question needs; when in doubt, be shorter.)`;
const briefCue = (question: string) =>
  `${question}\n\n(Keep the answer brief: one or two short paragraphs.)`;

describe("query stream", () => {
  it("returns the saved answer and citations through MCP ask", async () => {
    const answer = "See [Alpha](wiki/alpha.md).";
    const language = makeScriptedLanguageModel({
      streams: [{ kind: "parts", parts: [tokenPart(answer), finishPart("stop")] }],
    });
    await startHarness({ language });
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, currentState().token),
    );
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

  it("persists a stop before preparation without starting a model request", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });
    const replyId = uuid(crypto.randomUUID());
    const exchangeId = uuid(crypto.randomUUID());
    const sessionId = await runDb(
      Effect.gen(function* () {
        const admission = yield* ReplyAdmission;
        const response = yield* admission.accept(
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
          {
            kind: "stream",
            stream: Stream.fromIterable(answer ? [tokenPart(answer)] : []).pipe(
              Stream.concat(Stream.never),
              Stream.ensuring(Effect.sync(() => (released = true))),
            ),
          },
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
          expect(language.streamCalls).toHaveLength(1);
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
      expect(language.streamCalls).toHaveLength(2);
      expect(language.streamCalls[1].messages).toEqual(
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
              toolCallPart(1, "search-pending", "web_search", { query: "capital" }),
              finishPart("tool_calls"),
            ],
          },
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
      expect(language.streamCalls).toHaveLength(2);
      expect(language.streamCalls[1].messages).toEqual(
        expect.arrayContaining([...node.context_messages!]),
      );
    },
  );

  it("stops a reply in flight when its vault is deleted and keeps what was saved for its owner", async () => {
    let released = false;
    const language = makeScriptedLanguageModel({
      streams: [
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
    expect(language.streamCalls).toHaveLength(1);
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
      streams: [{ kind: "parts", parts: [tokenPart("Finished."), finishPart("stop")] }],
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
            vaultId: id.vault,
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
    expect(language.streamCalls).toHaveLength(1);
  });

  it("stops an authorized private stream before sending progress after membership is revoked", async () => {
    const language = makeScriptedLanguageModel({ streams: [] });
    await startHarness({ language });
    await insertUser(id.bob, "revoked-bob@example.com");
    const events = await runDb(
      Effect.gen(function* () {
        const admission = yield* ReplyAdmission;
        const service = yield* RepliesService;
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d.insert(vaultMemberships).values({
            id: uuid(crypto.randomUUID()),
            vaultId: id.vault,
            userId: id.bob,
            role: "EDITOR",
          }),
        );
        const accepted = yield* admission.accept(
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
        const stream = yield* service.stream(id.bob, id.vault, accepted.reply_id);
        return yield* Stream.runCollect(
          stream.pipe(
            Stream.tap((event) =>
              event.event === "connected"
                ? db
                    .vault(id.vault)
                    .write((d) =>
                      d
                        .delete(vaultMemberships)
                        .where(
                          and(
                            eq(vaultMemberships.userId, id.bob),
                            eq(vaultMemberships.vaultId, id.vault),
                          ),
                        ),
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

  it("freezes an accepted inline question's mode and lets each later question choose", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("Brief answer."), finishPart("stop")] },
        { kind: "parts", parts: [tokenPart("Further answer."), finishPart("stop")] },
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
    const accepted = await runDb(
      Effect.flatMap(ReplyAdmission, (service) => service.accept(id.alice, id.vault, input)),
    );
    expect(language.streamCalls).toHaveLength(0);
    expect((await api(repliesPath, input)).response.status).toBe(202);
    expect(replySnapshots((await tailReply(accepted.reply_id)).text).at(-1)?.status).toBe(
      "completed",
    );
    expect(String(language.streamCalls[0].messages[0].content)).toContain("This is a BTW");
    expect(String(language.streamCalls[0].messages[0].content)).toContain(
      "Today's date is 2026-07-10 (UTC).",
    );
    const next = await runReply({
      question: "Take this further",
      session: { kind: "existing", id: accepted.session_id },
    });
    expect(next.snapshots.at(-1)?.status).toBe("completed");
    expect(String(language.streamCalls[1].messages[0].content)).not.toContain("This is a BTW");
    const inline = await runReply({
      question: "And briefly?",
      inline: true,
      session: { kind: "existing", id: accepted.session_id },
    });
    expect(inline.snapshots.at(-1)?.status).toBe("completed");
    expect(String(language.streamCalls[2].messages[0].content)).toContain("This is a BTW");
    const records = await readSessionEvents(accepted.session_id);
    expect(
      records
        .filter((record) => record.type === "settlement")
        .map((record) => record.generation?.mode),
    ).toEqual(["btw", "query", "btw"]);
    expect(language.streamCalls).toHaveLength(3);
  });

  it("redispatches a marked operation when its workflow is absent without generating twice", async () => {
    const language = makeScriptedLanguageModel({
      streams: [{ kind: "parts", parts: [tokenPart("Reconciled once."), finishPart("stop")] }],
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
        const admission = yield* ReplyAdmission;
        const db = yield* testDb;
        const result = yield* admission.accept(id.alice, id.vault, input);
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
    expect(language.streamCalls).toHaveLength(1);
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
        Effect.flatMap(ReplyAdmission, (service) =>
          service.accept(
            id.alice,
            id.vault,
            Schema.decodeUnknownSync(CreateReplyRequest)({
              reply_id: `00000000-0000-4000-8000-00000000900${suffix}`,
              exchange_id: crypto.randomUUID(),
              question: "Still owed",
              session: { kind: "new", idempotency_key: `fair-scan-${suffix}` },
            }),
          ),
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
    const log = vi.fn<StructuredLogger["Service"]["warn"]>(() => Effect.void);
    const diagnostic = "storage read refused";
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("Recovered after storage."), finishPart("stop")] },
      ],
    });
    await startHarness({
      language,
      logger: Layer.succeed(StructuredLogger, { info: log, warn: log, error: log }),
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
    const accepted = await runDb(
      Effect.flatMap(ReplyAdmission, (service) => service.accept(id.alice, id.vault, input)),
    );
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
    expect(language.streamCalls).toHaveLength(1);
  });

  it("builds personal origin context from user storage and degrades missing refs", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("Stored answer."), finishPart("stop")] },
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
    expect(JSON.stringify(language.streamCalls[1]?.messages)).toContain(
      "Document not found: refs/bogus.md",
    );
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

    await currentState().started.close();
    await rm(currentState().storageRoot, { recursive: true, force: true });
    state = undefined;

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
    expect(language.streamCalls).toHaveLength(1);

    const events = (await readSessionEvents(identifiers.session_id)).filter(
      (event) => event.type !== "conversation",
    );
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.reply_id)).toEqual([replyId, replyId]);
    expect(events.map((event) => event.type)).toEqual(["attempt", "settlement"]);
  });

  it("records the clean question and inherits one anchored document read, stubbing it only when older", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("Root answer."), finishPart("stop")] },
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-latest", "read_document", { path: "wiki/alpha.md" }),
            finishPart("tool_calls"),
          ],
        },
        { kind: "parts", parts: [tokenPart("Second answer."), finishPart("stop")] },
        { kind: "parts", parts: [tokenPart("Third answer."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const source = "---\ntitle: Raw Source\n---\nThe original document body.";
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
    await finishReply({
      question: "And then?",
      session: { kind: "existing", id: root.session_id },
      origin_path: origin.doc_path,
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
      language.streamCalls[1]!.messages.filter((message) => message.role === "user").map(
        (message) => message.content,
      ),
    ).toEqual([lengthCue(composed), lengthCue("What follows?")]);
    expect(
      language.streamCalls[1]!.messages.find(
        (message) => message.role === "tool" && message.tool_call_id === read.call.id,
      )?.content,
    ).toBe(toolContent);
    const third = language.streamCalls[3]!.messages;
    expect(language.streamCalls).toHaveLength(4);
    expect(third).toContainEqual({
      role: "tool",
      tool_call_id: read.call.id,
      content: "(tool result omitted from context; call the tool again if you need it)",
    });
    const latest = language.streamCalls[2]!.messages.find(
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
    ).toEqual(["Root answer.", "Second answer.", "Third answer."]);
  });

  it("keeps an unfinished provider stream private without fallback and allows explicit retry", async () => {
    const partial = "Private partial must not be shared.";
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "stream",
          stream: parseChatStream(
            new Response(
              `data: ${JSON.stringify({
                choices: [{ delta: { content: partial }, finish_reason: null }],
              })}\n\n`,
            ),
          ),
        },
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
    expect(language.streamCalls.map((call) => call.model)).toEqual(["primary/test-model"]);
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
    ]);
  });

  it("retries the original document question without later context", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [tokenPart("Incomplete answer.")],
          errorAfterParts: new ModelProviderError({ message: "provider secret" }),
        },
        { kind: "parts", parts: [tokenPart("A later answer."), finishPart("stop")] },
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
    const messages = language.streamCalls[2]!.messages;
    expect(
      messages.filter((message) => message.role === "user").map((message) => message.content),
    ).toEqual([
      lengthCue(
        'Passage:\n> The surrounding passage.\n\nHighlighted: "The highlighted claim."\n\nTry this answer',
      ),
    ]);
    expect(String(messages[0].content)).not.toContain("This is a BTW");
    expect(language.streamCalls).toHaveLength(3);
    expect((await readSessionEvents(first.session_id)).at(-2)).toMatchObject({
      type: "attempt",
      reply_id: retryId,
      exchange_id: EX_RETRY,
      parent_reply_id: null,
      previous_attempt_id: first.reply_id,
    });
    expect((await retryReply(retryId)).response.status).toBe(400);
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

    const systemMessage = language.streamCalls[0]?.messages[0];
    if (typeof systemMessage?.content !== "string") throw new Error("system prompt missing");
    const systemPromptHash = promptContentHash(systemMessage.content);
    const replyId = snapshots.at(-1)?.reply_id;
    if (replyId === undefined) throw new Error("reply id missing");
    await expect
      .poll(() =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account
              .query((d) => d.select({ id: llmCostEvents.id }).from(llmCostEvents))
              .pipe(Effect.orDie);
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
            .query((d) => d.select().from(prompts).where(eq(prompts.hash, systemPromptHash)))
            .pipe(Effect.orDie),
          reply: yield* db.account
            .query((d) =>
              d
                .select()
                .from(replies)
                .where(eq(replies.id, uuid(replyId))),
            )
            .pipe(Effect.orDie),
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
      generationCursor: 10,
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
        { kind: "parts", parts: [tokenPart("Parent answer."), finishPart("stop")] },
        { kind: "parts", parts: [tokenPart("Before answer."), finishPart("stop")] },
        {
          kind: "parts",
          parts: [tokenPart("Partial BTW.")],
          errorAfterParts: new ModelProviderError({ message: "provider failure" }),
        },
        ...["First BTW answer.", "Main answer.", "Second BTW answer.", "Continued answer."].map(
          (answer) => ({ kind: "parts" as const, parts: [tokenPart(answer), finishPart("stop")] }),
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
    expect(String(language.streamCalls[3]!.messages[0].content)).toContain("This is a BTW");
    expect(dialogue(language.streamCalls[3]!.messages)).toEqual(branch);
    expect(dialogue(language.streamCalls[5]!.messages)).toEqual([
      ...branch,
      ["user", briefCue("Second BTW")],
      ["assistant", "Second BTW answer."],
    ]);
    expect(dialogue(language.streamCalls[4]!.messages)).toEqual([
      ...branch.slice(0, 4),
      ["user", lengthCue("Main follow-up")],
      ["assistant", "Main answer."],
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
    expect(language.streamCalls).toHaveLength(7);
    expect(String(language.streamCalls[6]!.messages[0].content)).not.toContain("This is a BTW");
    expect(dialogue(language.streamCalls[6]!.messages)).toEqual([
      ...branch,
      ["user", briefCue("Second BTW")],
      ["assistant", "Second BTW answer."],
      ["user", lengthCue("Continue the thought")],
      ["assistant", "Continued answer."],
    ]);
  });

  it("chains past a failed reply without losing it from private history", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("A."), finishPart("stop")] },
        { kind: "fail", error: new ModelProviderError({ message: "provider secret" }) },
        { kind: "parts", parts: [tokenPart("C."), finishPart("stop")] },
      ],
    });
    await startHarness({ language });
    const root = await finishReply({ question: "First question" });
    const session = { kind: "existing", id: root.session_id };
    await finishReply({ question: "Second question", session }, "failed");
    await finishReply({ question: "Third question", session });
    expect(
      language.streamCalls[2]!.messages.filter((message) => message.role !== "system").map(
        (message) => [message.role, message.content],
      ),
    ).toEqual([
      ["user", lengthCue("First question")],
      ["assistant", "A."],
      ["user", lengthCue("Third question")],
      ["assistant", "C."],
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

  it("preloads origin documents with raw frontmatter intact", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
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
        yield* db
          .vault(id.vault)
          .write((d) => d.delete(searchIndex))
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(searchIndex).values([
              {
                vaultId: id.vault,
                path: "raw/texts/semantic.md",
                chunkIndex: 0,
                heading: "Semantic",
                body: "Assemblies coordinate strike committees through recallable delegates.",
                contentHash: "semantic-0",
                embedding: vector1024([1, 0, 0]),
              },
              {
                vaultId: id.vault,
                path: "raw/texts/bm25-first.md",
                chunkIndex: 0,
                heading: "Lexical",
                body: "dual power dual power dual power",
                contentHash: "bm25-0",
              },
              {
                vaultId: id.vault,
                path: "raw/texts/bm25-second.md",
                chunkIndex: 0,
                heading: "Lexical",
                body: "dual power",
                contentHash: "bm25-1",
              },
            ]),
          )
          .pipe(Effect.orDie);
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
      streams: [{ kind: "parts", parts: [tokenPart("Off"), finishPart("stop", "off")] }],
    });
    await startHarness({ language: offLanguage });
    await runReply({ question: "Can you use the web?" });
    expect(offLanguage.streamCalls[0].tools.map((tool) => tool.function.name)).not.toContain(
      "web_search",
    );
    expect(String(offLanguage.streamCalls[0].messages[0].content)).not.toContain("WEB SEARCH");
    await currentState().started.close();
    await rm(currentState().storageRoot, { recursive: true, force: true });
    state = undefined;

    const missingParallelLanguage = makeScriptedLanguageModel({
      streams: [
        { kind: "parts", parts: [tokenPart("No parallel"), finishPart("stop", "no-parallel")] },
      ],
    });
    await startHarness({ language: missingParallelLanguage });
    await resetDatabase();
    await seedFixtures(true);
    state = { ...currentState(), token: await issueToken(id.alice) };
    await runReply({ question: "Can config enable web without key?" });
    expect(
      missingParallelLanguage.streamCalls[0].tools.map((tool) => tool.function.name),
    ).not.toContain("web_search");
    expect(String(missingParallelLanguage.streamCalls[0].messages[0].content)).not.toContain(
      "WEB SEARCH",
    );
    await currentState().started.close();
    await rm(currentState().storageRoot, { recursive: true, force: true });
    state = undefined;

    const onLanguage = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-web", "web_search", { query: "recent factual query" }),
            finishPart("tool_calls", "web-round"),
          ],
        },
        { kind: "parts", parts: [tokenPart("On"), finishPart("stop", "web-final")] },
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
        excerpts: ["Fact one plus analysis."],
      },
    ]);
    await startHarness({ language: onLanguage, parallel });
    await resetDatabase();
    await seedFixtures(true);
    state = { ...currentState(), token: await issueToken(id.alice) };

    const { snapshots } = await runReply({ question: "Need current facts" });
    expect(onLanguage.streamCalls[0].tools.map((tool) => tool.function.name)).toContain(
      "web_search",
    );
    expect(String(onLanguage.streamCalls[0].messages[0].content)).toContain("WEB SEARCH");
    expect(parallel.calls).toEqual([
      { question: "Need current facts", query: "recent factual query" },
    ]);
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

  it("fails an ask on an invalid config.yaml with the reason, before asking the model", async () => {
    const language = makeScriptedLanguageModel({
      streams: [{ kind: "parts", parts: [tokenPart("Unused"), finishPart("stop", "unused")] }],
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
    await currentState().started.close();
    await rm(currentState().storageRoot, { recursive: true, force: true });
    state = undefined;

    const loopLanguage = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-list", "list_articles", { contains: "Alpha" }),
            finishPart("tool_calls", "ok-round"),
          ],
        },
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
    expect(language.streamCalls).toHaveLength(2);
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

  it("uses exact genre matching while keeping query_documents limit clamped", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [
            toolCallPart(0, "tc-query", "query_documents", {
              genre: "theor",
              limit: 100,
            }),
            finishPart("tool_calls", "genre-round"),
          ],
        },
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
  });

  it("continues invisibly on retryable primary-model fallback", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        { kind: "fail", error: retryableModelError("429") },
        { kind: "parts", parts: [tokenPart("Fallback"), finishPart("stop", "fallback-gen")] },
      ],
    });
    await startHarness({ language });

    const { snapshots } = await runReply({ question: "fallback please" });

    expect(language.streamCalls.map((call) => call.model)).toEqual([
      "primary/test-model",
      "fallback/test-model",
    ]);
    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Fallback" });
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
        yield* db
          .vault(id.vault)
          .write((d) => d.delete(searchIndex))
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(searchIndex).values(
              Object.entries(bodies).map(([path, body]) => ({
                vaultId: id.vault,
                path,
                chunkIndex: 0,
                heading: "",
                body,
                contentHash: path,
              })),
            ),
          )
          .pipe(Effect.orDie);
        yield* db.vault(id.vault).quantizeSearchIndex;
      }),
    );
    const found = async (query: string) => {
      const response = await fetch(
        `${currentState().started.url}/v1/vaults/${id.vault}/search?q=${encodeURIComponent(query)}`,
        { headers: authHeaders(currentState().token) },
      );
      expect(response.status).toBe(200);
      const hits: { readonly path: string }[] = await response.json();
      return hits.map((hit) => hit.path);
    };

    expect(await found("self-determination")).toEqual(["raw/texts/nations.md"]);
    expect(await found("Ленин!")).toEqual(["raw/texts/lenin.md"]);
    expect(await found("café, naïve")).toEqual(["raw/texts/cafe.md"]);
  });

  it("falls through to the next model on a transient provider failure and fails a truncated answer", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "fail",
          error: new ModelProviderError({ message: "provider returned 503", transient: true }),
        },
        { kind: "parts", parts: [tokenPart("Fallback"), finishPart("stop", "fallback-gen")] },
        { kind: "parts", parts: [tokenPart("Cut off mid"), finishPart("length", "length-gen")] },
        { kind: "parts", parts: [finishPart("stop", "empty-gen")] },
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

  it("falls back to generation cost lookup after done when streamed cost is absent", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
        {
          kind: "parts",
          parts: [tokenPart("Lookup"), finishPart("stop", "lookup-gen")],
        },
      ],
    });
    const costs = makeCostLookup(new Map([["lookup-gen", 0.042]]));
    await startHarness({ language, costs });

    const { snapshots } = await runReply({ question: "cost fallback" });

    expect(snapshots.at(-1)).toMatchObject({ status: "completed", answer: "Lookup" });
    expect(costs.lookups).toEqual(["lookup-gen"]);
    await expect
      .poll(() =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account
              .query((d) => d.select().from(llmCostEvents))
              .pipe(Effect.orDie);
          }),
        ),
      )
      .toMatchObject([{ costUsd: "0.042000" }]);
  });

  it("does not write a cost row or lookup fallback for zero streamed cost", async () => {
    const language = makeScriptedLanguageModel({
      streams: [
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
