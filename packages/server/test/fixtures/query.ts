import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  authCodes,
  backlinks,
  llmCostEvents,
  searchIndex,
  topics,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
  AccountDatabase,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./test-db.ts";
import {
  CreateReplyRequest,
  CreateReplyResponse,
  Email,
  SessionId,
  Uuid,
} from "@great-minds/domain";
import { Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { afterEach, assert, expect } from "vitest";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { makeAppLayer } from "../../src/app-layer.ts";
import { ClockService, makeTestClock } from "../../src/platform/clock.ts";
import { AppConfig, type AppConfigShape } from "../../src/platform/config.ts";
import { StructuredLogger, StructuredLoggerLive } from "../../src/platform/logging.ts";
import { type LlmAssistantToolCall, type LlmMessage } from "../../src/platform/llm.ts";
import { searchQueryInput } from "../../src/platform/embeddings.ts";
import { makeTestMailer } from "../../src/platform/mailer.ts";
import { RepliesService } from "../../src/conversations/replies.ts";
import { startServer } from "../../src/server.ts";
import { SessionsService } from "../../src/conversations/sessions.ts";
import { ReplyAdmission } from "../../src/conversations/history/admission.ts";
import { ReplySettlement } from "../../src/conversations/history/settlement.ts";
import { parseHistory } from "../../src/conversations/history/history.ts";
import type { HistoryStoreShape } from "../../src/conversations/history/store.ts";
import { replyHistoryTestDatabaseUrl, resetWorkflowQueue } from "./reply-history-database.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";
import { seedSources } from "./source-documents.ts";
import { WebSessionService } from "../../src/accounts/web-sessions.ts";
import { authHeaders, issueSession } from "./web-session.ts";
import {
  makeEmbeddings,
  makeCostLookup,
  makeDisabledParallelSearch,
  makeParallelSearch,
  makeScriptedLanguageModel,
} from "../query-stubs.ts";
import { VaultAccessService } from "../../src/vaults/vault-access.ts";

export const initialTime = new Date("2026-07-10T12:00:00.000Z");
export const uuid = Schema.decodeUnknownSync(Uuid);

export const id = {
  alice: uuid("00000000-0000-4000-8000-000000020001"),
  bob: uuid("00000000-0000-4000-8000-000000020002"),
  vault: uuid("00000000-0000-4000-8000-000000020101"),
  topicAlpha: uuid("00000000-0000-4000-8000-000000020301"),
  topicBeta: uuid("00000000-0000-4000-8000-000000020302"),
  articleAlpha: uuid("00000000-0000-4000-8000-000000020401"),
  articleBeta: uuid("00000000-0000-4000-8000-000000020402"),
  source: uuid("00000000-0000-4000-8000-000000020501"),
} as const;

export const EX_ACCEPTED_ONCE = "00000000-0000-4000-8000-000000000302";
export const EX_ANCHORED = "00000000-0000-4000-8000-000000000303";
export const EX_FAILED = "00000000-0000-4000-8000-00000000030a";
export const EX_RETRY = "00000000-0000-4000-8000-00000000030b";
export const EX_BRANCH_PARENT = "00000000-0000-4000-8000-00000000030f";
export const EX_BRANCH_BTW_1 = "00000000-0000-4000-8000-000000000310";
export const EX_BRANCH_BTW_2 = "00000000-0000-4000-8000-000000000311";

export type TestServices =
  | AppConfig
  | AccountDatabase
  | VaultFiles
  | ClockService
  | RepliesService
  | ReplyAdmission
  | ReplySettlement
  | SessionsService
  | StructuredLogger
  | VaultAccessService
  | WebSessionService
  | WorkflowEngine.WorkflowEngine;

export type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly storageRoot: string;
  readonly token: string;
};

export type HarnessOptions = {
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

export const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

export const databaseUrl = () => replyHistoryTestDatabaseUrl;

export const testConfig = (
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

export const memberGrant = (userId: Uuid, vaultId: Uuid) =>
  Effect.flatMap(VaultAccessService, (access) => access.requireMember(userId, vaultId));

export const acceptReply = (userId: Uuid, vaultId: Uuid, input: CreateReplyRequest) =>
  Effect.gen(function* () {
    const admission = yield* ReplyAdmission;
    return yield* admission.accept(yield* memberGrant(userId, vaultId), input);
  });

export const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

export const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(llmCostEvents)).pipe(Effect.orDie);
      yield* db.reset;
    }),
  );

export const writeVaultFile = async (vaultId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "vaults", vaultId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

export const writeUserFile = async (userId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "users", userId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

export const issueToken = (userId: Uuid) => runDb(issueSession(userId));

export const insertUser = (userId: Uuid, email: string) =>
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

export const startHarness = async (options: HarnessOptions) => {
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

export const startLiveHarness = async () => {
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

export const seedFixtures = async (webSearch: boolean) => {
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
              slug: "alpha",
              title: "Alpha",
              description: "Alpha topic",
              articleStatus: "rendered",
            },
            {
              topicId: id.topicBeta,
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
              path: "wiki/alpha.md",
              chunkIndex: 0,
              heading: "Alpha heading",
              body: "Capital appears in the alpha article.",
              contentHash: "alpha-0",
            },
            {
              path: "raw/texts/source.md",
              chunkIndex: 0,
              heading: "Raw heading",
              body: "Value appears in the raw source.",
              contentHash: "raw-0",
            },
            {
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

export const api = async (path: string, body: unknown) => {
  return await apiWithToken(path, body, currentState().token);
};

export const apiWithToken = async (path: string, body: unknown, token: string) => {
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

export type ReplySnapshot = {
  readonly reply_id: string;
  readonly status: "admitting" | "running" | "settling" | "completed" | "failed" | "stopped";
  readonly answer: string;
  readonly sources: readonly Record<string, unknown>[];
  readonly error: string | null;
  readonly version: number;
};

export const replySnapshots = (text: string): ReplySnapshot[] =>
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

export const runReply = async (body: Record<string, unknown>) => {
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

export const finishReply = async (
  body: Record<string, unknown>,
  status: ReplySnapshot["status"] = "completed",
) => {
  const result = await runReply(body);
  expect(result.snapshots.at(-1)).toMatchObject({ status });
  assert(result.accepted);
  return result.accepted;
};

export const tailReply = async (replyId: string) => {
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

export const retryReply = async (replyId: string, nextReplyId = crypto.randomUUID()) => {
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

export const readSessionEvents = async (sessionId: string) => {
  const content = await readFile(
    join(currentState().storageRoot, "users", id.alice, "conversations", `${sessionId}.jsonl`),
    "utf8",
  );
  const parsed = parseHistory(SessionId.make(sessionId), new TextEncoder().encode(content));
  if (Result.isFailure(parsed)) throw parsed.failure;
  return parsed.success.records;
};

export const getWithToken = (path: string) =>
  fetch(`${currentState().started.url}/v1${path}`, {
    headers: authHeaders(currentState().token),
  });

export type OriginReadHit = {
  readonly index: number;
  readonly call: LlmAssistantToolCall;
};

export const originReadHits = (messages: readonly LlmMessage[]): readonly OriginReadHit[] => {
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

export const vector1024 = (head: readonly number[]) => [
  ...head,
  ...Array.from({ length: 1024 - head.length }, () => 0),
];

export const repliesPath = `/vaults/${id.vault}/replies`;

export const stopHarness = async () => {
  if (state !== undefined) {
    const root = state.storageRoot;
    await resetDatabase();
    await state.started.close();
    await rm(root, { recursive: true, force: true });
    state = undefined;
  }
};

export const reissueToken = async () => {
  state = { ...currentState(), token: await issueToken(id.alice) };
};

export const lengthCue = (question: string) =>
  `${question}\n\n(Match the length to what this question needs; when in doubt, be shorter.)`;
export const briefCue = (question: string) =>
  `${question}\n\n(Keep the answer brief: one or two short paragraphs.)`;

export const useQuery = () => {
  afterEach(stopHarness);
};
