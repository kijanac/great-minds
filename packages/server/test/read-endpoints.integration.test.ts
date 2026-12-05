import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  apiKeys,
  authCodes,
  backlinks,
  pipelineRuns,
  replies,
  searchIndex,
  sessions,
  sourceDocuments,
  topicRelated,
  topics,
  userDocuments,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { onlyVault } from "./fixtures/test-db.ts";
import { Email, SessionId, SessionResponse, Uuid } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Deferred, Effect, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { makeAppLayer, type AppLayerServices } from "../src/app-layer.ts";
import { makeReplyAdmission } from "../src/conversations/history/admission.ts";
import { HistorySettlementWrite } from "../src/conversations/history/schema.ts";
import { ReplySettlement } from "../src/conversations/history/settlement.ts";
import {
  HistoryStore,
  type HistoryStoreShape,
  type HistoryAddress,
} from "../src/conversations/history/store.ts";
import { RandomBytesService } from "../src/platform/random.ts";
import { PdfRenderer } from "../src/conversations/publication/pdf.ts";
import { VaultAccessService } from "../src/vaults/vault-access.ts";
import { command } from "./fixtures/reply-admission.ts";
import { completion } from "./fixtures/conversation-history.ts";
import { ConversationTurnFixture, savedConversation } from "./fixtures/saved-conversation.ts";
import { ClockService, makeTestClock } from "../src/platform/clock.ts";
import { AppConfig, type AppConfigShape } from "../src/platform/config.ts";
import { sha256Hex } from "../src/platform/crypto.ts";
import { StructuredLoggerLive } from "../src/platform/logging.ts";
import { makeTestMailer } from "../src/platform/mailer.ts";
import { startServer } from "../src/server.ts";
import { authHeaders, issueSession } from "./fixtures/web-session.ts";
import {
  replyHistoryTestDatabaseUrl,
  resetWorkflowQueue,
} from "./fixtures/reply-history-database.ts";
import { TestWorkflowEngineLive } from "./fixtures/workflow-engine.ts";
import { seedSources, type SeededSource } from "./fixtures/source-documents.ts";
import { openMcp } from "./fixtures/mcp.ts";

const initialTime = new Date("2026-07-09T12:00:00.000Z");
const uuid = Schema.decodeUnknownSync(Uuid);
const sessionId = Schema.decodeUnknownSync(SessionId);

const id = {
  alice: uuid("00000000-0000-4000-8000-000000000001"),
  bob: uuid("00000000-0000-4000-8000-000000000002"),
  mallory: uuid("00000000-0000-4000-8000-000000000003"),
  vaultAlpha: uuid("00000000-0000-4000-8000-000000000101"),
  vaultBeta: uuid("00000000-0000-4000-8000-000000000102"),
  unknownVault: uuid("00000000-0000-4000-8000-000000000199"),
  runAlpha: uuid("00000000-0000-4000-8000-000000000201"),
  topicAlpha: uuid("00000000-0000-4000-8000-000000000301"),
  topicBeta: uuid("00000000-0000-4000-8000-000000000302"),
  topicGamma: uuid("00000000-0000-4000-8000-000000000303"),
  topicIndex: uuid("00000000-0000-4000-8000-000000000304"),
  topicArchived: uuid("00000000-0000-4000-8000-000000000305"),
  topicOtherVault: uuid("00000000-0000-4000-8000-000000000306"),
  articleAlpha: uuid("00000000-0000-4000-8000-000000000401"),
  articleBeta: uuid("00000000-0000-4000-8000-000000000402"),
  articleGamma: uuid("00000000-0000-4000-8000-000000000403"),
  articleIndex: uuid("00000000-0000-4000-8000-000000000404"),
  articleArchived: uuid("00000000-0000-4000-8000-000000000405"),
  articleOtherVault: uuid("00000000-0000-4000-8000-000000000406"),
  sourceBook: uuid("00000000-0000-4000-8000-000000000501"),
  sourceArticle: uuid("00000000-0000-4000-8000-000000000502"),
  sourceSpeech: uuid("00000000-0000-4000-8000-000000000503"),
  sourceOtherVault: uuid("00000000-0000-4000-8000-000000000504"),
  sourceEncoded: uuid("00000000-0000-4000-8000-000000000505"),
  apiKeyAlice: uuid("00000000-0000-4000-8000-000000000601"),
  sessionAliceOlder: sessionId("00000000-0000-4000-8000-00000000b001"),
  sessionAliceMain: sessionId("00000000-0000-4000-8000-00000000b002"),
  sessionAliceBtw: sessionId("00000000-0000-4000-8000-00000000b003"),
  sessionBob: sessionId("00000000-0000-4000-8000-00000000b004"),
  sessionNoMarkdown: sessionId("00000000-0000-4000-8000-00000000b005"),
  sessionMalformed: sessionId("00000000-0000-4000-8000-00000000b006"),
} as const;

const EX_STALE = "00000000-0000-4000-8000-000000000801";
const EX_1 = "00000000-0000-4000-8000-000000000802";
const EX_1_BTW_1 = "00000000-0000-4000-8000-000000000803";
const EX_1_BTW_2 = "00000000-0000-4000-8000-000000000804";
const EX_2 = "00000000-0000-4000-8000-000000000805";
const EX_GOOD = "00000000-0000-4000-8000-000000000806";
const EX_ORIGIN_A = "00000000-0000-4000-8000-000000000809";
const EX_ORIGIN_P = "00000000-0000-4000-8000-00000000080a";

const aliceApiKey = "gm_alice_read_key";

type TestServices = AppLayerServices;

let afterHistoryRead: ((address: HistoryAddress) => Effect.Effect<void>) | undefined;
let pdfRenders = 0;
let pdfWait: { started: Deferred.Deferred<void>; interrupted: Deferred.Deferred<void> } | null =
  null;
const decorateReadHistories = (histories: HistoryStoreShape): HistoryStoreShape => ({
  ...histories,
  read: (address, receipt) =>
    Effect.gen(function* () {
      const file = yield* histories.read(address, receipt);
      if (afterHistoryRead !== undefined) yield* afterHistoryRead(address);
      return file;
    }),
});

type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly storageRoot: string;
};

type Fixture = {
  readonly aliceToken: string;
  readonly bobToken: string;
  readonly malloryToken: string;
  readonly aliceApiKey: string;
};

type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
};

type PageBody = {
  readonly items: readonly unknown[];
  readonly pagination: {
    readonly limit: number;
    readonly offset: number;
    readonly total: number;
  };
};

let state: TestState | undefined;
let fixture: Fixture | undefined;

const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

const currentFixture = () => {
  if (fixture === undefined) {
    throw new Error("fixture is not initialized");
  }
  return fixture;
};

const databaseUrl = () => replyHistoryTestDatabaseUrl;

const testConfig = (url: string, dataDir: string): AppConfigShape => ({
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
  openRouterApiKey: Option.none(),
  openRouterApiUrl: "https://openrouter.ai/api/v1",
  providers: new Map(),
  modelPrices: new Map(),
  parallelApiKey: Option.none(),
  parallelSearchUrl: "https://api.parallel.ai/v1beta/search",
  queryModel: "z-ai/glm-5.2",
  queryFallbackModels: ["deepseek/deepseek-v3.2"],
  extractModel: "deepseek/deepseek-v3.2",
  mapModel: "deepseek/deepseek-v3.2",
  reduceModel: "anthropic/claude-sonnet-4.6",
  renderModel: "qwen/qwen3.6-plus",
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
  embeddingModel: "qwen/qwen3-embedding-8b",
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

const buildTestState = async () => {
  const clock = makeTestClock(initialTime);
  const storageRoot = await mkdtemp(join(tmpdir(), "great-minds-read-storage-"));
  const configLayer = Layer.succeed(AppConfig, testConfig(databaseUrl(), storageRoot));
  const appLayer = makeAppLayer({
    workflowEngine: TestWorkflowEngineLive,
    config: configLayer,
    decorateHistory: decorateReadHistories,
    pdfRenderer: Layer.succeed(PdfRenderer, {
      render: () =>
        Effect.gen(function* () {
          pdfRenders += 1;
          const waiting = pdfWait;
          if (waiting !== null) {
            yield* Deferred.succeed(waiting.started, undefined);
            yield* Effect.never.pipe(
              Effect.onInterrupt(() => Deferred.succeed(waiting.interrupted, undefined)),
            );
          }
          return new TextEncoder().encode("%PDF-controlled-renderer");
        }),
    }),
    clock: clock.layer,
    mailer: makeTestMailer().layer,
    logger: StructuredLoggerLive,
  });
  const started = await startServer({ layer: appLayer, host: "127.0.0.1", port: 0 });
  return { started, clock, storageRoot } satisfies TestState;
};

const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

const acceptReadReply = (confirm = true) =>
  runDb(
    Effect.gen(function* () {
      const admission = makeReplyAdmission(
        (yield* testDb).account,
        yield* HistoryStore,
        yield* ClockService,
        yield* RandomBytesService,
        undefined,
      );
      const grant = yield* (yield* VaultAccessService).requireMember(id.alice, id.vaultAlpha);
      const input = command({ session: { kind: "existing", id: id.sessionAliceMain } });
      const accepted = yield* confirm
        ? admission.accept(grant, input)
        : admission.reserve(grant, input);
      return { input, accepted, admission };
    }),
  );

const sessionPath = (sessionId = id.sessionAliceMain) =>
  `/vaults/${id.vaultAlpha}/sessions/${sessionId}`;
const historyFile = (sessionId: SessionId) =>
  join(currentState().storageRoot, "users", id.alice, "conversations", `${sessionId}.jsonl`);
const updateReadReply = (replyId: Uuid, values: Partial<typeof replies.$inferInsert>) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.update(replies).set(values).where(eq(replies.id, replyId)));
    }),
  );

const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.reset;
    }),
  );

const resetStorage = async () => {
  const root = currentState().storageRoot;
  for (const entry of await readdir(root)) {
    if (entry !== ".conversation-history.lock")
      await rm(join(root, entry), { recursive: true, force: true });
  }
};

const writeVaultFile = async (vaultId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "vaults", vaultId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

const writeSessionFixture = (
  vaultId: Uuid,
  path: string,
  turns: readonly [ConversationTurnFixture, ...ConversationTurnFixture[]],
  context: { readonly session_id: SessionId; readonly reply_id: Uuid } | null = null,
) =>
  runDb(
    savedConversation(
      vaultId,
      sessionId(path.slice("sessions/".length, -".jsonl".length)),
      turns,
      context,
    ),
  );

const replyNode = (
  replyId: string,
  exchangeId: string,
  question: string,
  answer: string,
  ts: string,
  extra: {
    readonly parentReplyId?: string | null;
    readonly messages?: readonly unknown[];
    readonly sources?: readonly unknown[];
  } = {},
) =>
  Schema.decodeUnknownSync(ConversationTurnFixture)({
    replyId,
    exchangeId,
    question,
    answer,
    timestamp: ts,
    parentReplyId: extra.parentReplyId ?? null,
    messages: extra.messages ?? [
      { role: "user", content: question },
      { role: "assistant", content: answer },
    ],
    sources: extra.sources ?? [],
  });

const issueToken = (userId: Uuid) => runDb(issueSession(userId));

const seedFixtures = async (): Promise<Fixture> => {
  await runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account
        .write((d) =>
          d.insert(users).values([
            {
              id: id.alice,
              email: Email.make("alice@example.com"),
              createdAt: new Date("2026-07-01T00:00:00.000Z"),
            },
            {
              id: id.bob,
              email: Email.make("bob@example.com"),
              createdAt: new Date("2026-07-01T00:01:00.000Z"),
            },
            {
              id: id.mallory,
              email: Email.make("mallory@example.com"),
              createdAt: new Date("2026-07-01T00:02:00.000Z"),
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* Effect.forEach(
        [id.vaultAlpha, id.vaultBeta],
        (vaultId) =>
          db.vault(vaultId).transaction((tx) =>
            Effect.gen(function* () {
              yield* tx.insert(vaults).values(
                onlyVault(vaultId, {
                  [id.vaultAlpha]: [
                    {
                      id: id.vaultAlpha,
                      name: "Alpha Vault",
                      ownerId: id.alice,
                      createdAt: new Date("2026-07-02T00:00:00.000Z"),
                    },
                  ],
                  [id.vaultBeta]: [
                    {
                      id: id.vaultBeta,
                      name: "Beta Vault",
                      ownerId: id.bob,
                      createdAt: new Date("2026-07-03T00:00:00.000Z"),
                    },
                  ],
                }),
              );
              yield* tx.insert(vaultMemberships).values(
                onlyVault(vaultId, {
                  [id.vaultAlpha]: [
                    {
                      id: uuid("00000000-0000-4000-8000-000000000701"),
                      userId: id.alice,
                      role: "EDITOR" as const,
                    },
                    {
                      id: uuid("00000000-0000-4000-8000-000000000702"),
                      userId: id.bob,
                      role: "EDITOR" as const,
                    },
                  ],
                  [id.vaultBeta]: [
                    {
                      id: uuid("00000000-0000-4000-8000-000000000703"),
                      userId: id.bob,
                      role: "EDITOR" as const,
                    },
                    {
                      id: uuid("00000000-0000-4000-8000-000000000704"),
                      userId: id.alice,
                      role: "VIEWER" as const,
                    },
                  ],
                }),
              );
            }),
          ),
        { discard: true },
      );
      yield* db.account
        .write((d) =>
          d.insert(apiKeys).values({
            id: id.apiKeyAlice,
            userId: id.alice,
            keyHash: sha256Hex(aliceApiKey),
            label: "read automation",
            revoked: false,
            createdAt: new Date("2026-07-04T00:00:00.000Z"),
          }),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vaultAlpha)
        .write((d) =>
          d.insert(pipelineRuns).values({
            id: id.runAlpha,
            trigger: "manual",
            status: "completed",
            currentPhase: "render",
            createdAt: new Date("2026-07-05T00:00:00.000Z"),
            updatedAt: new Date("2026-07-05T01:00:00.000Z"),
            completedAt: new Date("2026-07-05T01:00:00.000Z"),
          }),
        )
        .pipe(Effect.orDie);
      yield* Effect.forEach(
        [id.vaultAlpha, id.vaultBeta],
        (vaultId) =>
          db
            .vault(vaultId)
            .write((d) =>
              d.insert(topics).values(
                onlyVault(vaultId, {
                  [id.vaultAlpha]: [
                    {
                      topicId: id.topicAlpha,
                      slug: "alpha-practice",
                      title: "alpha Practice",
                      description: "Alpha",
                    },
                    {
                      topicId: id.topicBeta,
                      slug: "beta-theory",
                      title: "Beta Theory",
                      description: "Beta",
                    },
                    {
                      topicId: id.topicGamma,
                      slug: "gamma-lines",
                      title: "gamma Lines",
                      description: "Gamma",
                    },
                    {
                      topicId: id.topicIndex,
                      slug: "_index",
                      title: "Index",
                      description: "Index",
                    },
                    {
                      topicId: id.topicArchived,
                      slug: "archived-essay",
                      title: "Archived Essay",
                      description: "Archived",
                      articleStatus: "archived",
                      supersededBy: id.topicBeta,
                    },
                  ],
                  [id.vaultBeta]: [
                    {
                      topicId: id.topicOtherVault,
                      slug: "other-vault",
                      title: "Other Vault",
                      description: "Other",
                    },
                  ],
                }),
              ),
            )
            .pipe(Effect.orDie),
        { discard: true },
      );
      yield* Effect.forEach(
        [id.vaultAlpha, id.vaultBeta],
        (vaultId) =>
          db
            .vault(vaultId)
            .write((d) =>
              d.insert(wikiArticles).values(
                onlyVault(vaultId, {
                  [id.vaultAlpha]: [
                    {
                      id: id.articleAlpha,
                      topicId: id.topicAlpha,
                      filePath: "wiki/alpha-practice.md",
                      fileHash: "hash-alpha",
                      bodyHash: "body-alpha",
                      title: "alpha Practice",
                      precis: "Alpha precis",
                      updatedAt: new Date("2026-07-09T10:00:00.000Z"),
                      renderRunId: id.runAlpha,
                      tags: ["practice"],
                    },
                    {
                      id: id.articleBeta,
                      topicId: id.topicBeta,
                      filePath: "wiki/beta-theory.md",
                      fileHash: "hash-beta",
                      bodyHash: "body-beta",
                      title: "Beta Theory",
                      precis: "Beta precis",
                      updatedAt: new Date("2026-07-09T12:00:00.000Z"),
                      tags: ["theory"],
                    },
                    {
                      id: id.articleGamma,
                      topicId: id.topicGamma,
                      filePath: "wiki/gamma-lines.md",
                      fileHash: "hash-gamma",
                      bodyHash: "body-gamma",
                      title: "gamma Lines",
                      precis: "Gamma precis",
                      updatedAt: new Date("2026-07-08T12:00:00.000Z"),
                      renderRunId: id.runAlpha,
                      tags: ["lines"],
                    },
                    {
                      id: id.articleIndex,
                      topicId: id.topicIndex,
                      filePath: "wiki/_index.md",
                      fileHash: "hash-index",
                      bodyHash: "body-index",
                      title: "Index",
                      precis: "Index precis",
                      updatedAt: new Date("2026-07-10T12:00:00.000Z"),
                      tags: [],
                    },
                    {
                      id: id.articleArchived,
                      topicId: id.topicArchived,
                      filePath: "archive/archived-essay.md",
                      fileHash: "hash-archived",
                      bodyHash: "body-archived",
                      title: "Archived Essay",
                      precis: "Archived precis",
                      updatedAt: new Date("2026-07-11T12:00:00.000Z"),
                      archived: true,
                      tags: ["archive"],
                    },
                  ],
                  [id.vaultBeta]: [
                    {
                      id: id.articleOtherVault,
                      topicId: id.topicOtherVault,
                      filePath: "wiki/other-vault.md",
                      fileHash: "hash-other",
                      bodyHash: "body-other",
                      title: "Other Vault",
                      precis: "Other precis",
                      updatedAt: new Date("2026-07-09T13:00:00.000Z"),
                      tags: [],
                    },
                  ],
                }),
              ),
            )
            .pipe(Effect.orDie),
        { discard: true },
      );
      yield* Effect.forEach(
        [id.vaultAlpha, id.vaultBeta],
        (vaultId) =>
          db
            .vault(vaultId)
            .transaction((tx) =>
              seedSources(
                tx,
                onlyVault<SeededSource>(vaultId, {
                  [id.vaultAlpha]: [
                    {
                      id: id.sourceBook,
                      filePath: "raw/books/capital.md",
                      fileHash: "source-hash-book",
                      bodyHash: "source-body-book",
                      sourceType: "book",
                      title: "Capital Volume",
                      author: "Karl Marx",
                      publishedDate: "1867",
                      url: "https://example.test/capital",
                      origin: "Marx Archive",
                      genre: "critique",
                      precis: "A critique of political economy",
                      tags: ["economics"],
                      derivedExtras: { tradition: "marxist" },
                      updatedAt: new Date("2026-07-09T11:00:00.000Z"),
                    },
                    {
                      id: id.sourceArticle,
                      filePath: "raw/articles/organization.md",
                      fileHash: "source-hash-article",
                      bodyHash: "source-body-article",
                      sourceType: "article",
                      title: "On Organization",
                      author: "V. I. Lenin",
                      genre: "essay",
                      tags: ["party"],
                      derivedExtras: {},
                      updatedAt: new Date("2026-07-09T09:00:00.000Z"),
                    },
                    {
                      id: id.sourceSpeech,
                      filePath: "raw/speeches/mass-strike.md",
                      fileHash: "source-hash-speech",
                      bodyHash: "source-body-speech",
                      sourceType: "speech",
                      precis: "Mentions Marx only in precis, not searchable fields",
                      author: "Rosa Luxemburg",
                      tags: [],
                      derivedExtras: {},
                      updatedAt: new Date("2026-07-09T08:00:00.000Z"),
                    },
                    {
                      id: id.sourceEncoded,
                      filePath: "raw/books/encoded title.md",
                      fileHash: "source-hash-encoded",
                      bodyHash: "source-body-encoded",
                      sourceType: "book",
                      title: "Encoded Title",
                      author: "Path Writer",
                      tags: [],
                      derivedExtras: {},
                      updatedAt: new Date("2026-07-09T06:00:00.000Z"),
                    },
                  ],
                  [id.vaultBeta]: [
                    {
                      id: id.sourceOtherVault,
                      filePath: "raw/books/beta.md",
                      fileHash: "source-hash-beta",
                      bodyHash: "source-body-beta",
                      sourceType: "book",
                      title: "Beta Source",
                      author: "Other Author",
                      tags: [],
                      derivedExtras: {},
                      updatedAt: new Date("2026-07-09T07:00:00.000Z"),
                    },
                  ],
                }),
              ),
            )
            .pipe(Effect.orDie),
        { discard: true },
      );
      yield* db
        .vault(id.vaultAlpha)
        .write((d) =>
          d.insert(topicRelated).values([
            {
              topicId: id.topicAlpha,
              relatedTopicId: id.topicBeta,
              sharedDocuments: 3,
              jaccard: 0.5,
            },
            {
              topicId: id.topicAlpha,
              relatedTopicId: id.topicGamma,
              sharedDocuments: 1,
              jaccard: 0.4,
            },
            {
              topicId: id.topicAlpha,
              relatedTopicId: id.topicArchived,
              sharedDocuments: 4,
              jaccard: 0.9,
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vaultAlpha)
        .write((d) =>
          d.insert(backlinks).values([
            {
              sourceArticleId: id.articleAlpha,
              targetArticleId: id.articleBeta,
            },
            {
              sourceArticleId: id.articleGamma,
              targetArticleId: id.articleAlpha,
            },
            {
              sourceArticleId: id.articleAlpha,
              targetArticleId: id.articleArchived,
            },
            {
              sourceArticleId: id.articleArchived,
              targetArticleId: id.articleAlpha,
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vaultAlpha)
        .write((d) =>
          d.insert(searchIndex).values(
            Array.from({ length: 106 }, (_, offset) => {
              const index = offset - 1;
              return {
                path: "raw/books/capital.md",
                chunkIndex: index,
                heading: index === -1 ? "Metadata" : index < 2 ? "Opening" : "Later",
                body: index === -1 ? "Synthetic metadata row" : `Capital chunk ${index}`,
                contentHash: `chunk-hash-${index}`,
              };
            }),
          ),
        )
        .pipe(Effect.orDie);
      yield* db.account
        .write((d) =>
          d.insert(sessions).values([
            {
              id: id.sessionAliceOlder,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "Earlier organizing question",
              origin: null,
              createdAt: new Date("2026-07-06T08:00:00.000Z"),
              updatedAt: new Date("2026-07-06T08:05:00.000Z"),
            },
            {
              id: id.sessionAliceMain,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "How should study circles use source material?",
              origin: {
                kind: "document",
                doc_path: "wiki/alpha-practice.md",
                origin_scope: "vault",
                passage: {
                  quote: "alpha-anchor",
                  context: "Alpha paragraph",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-07T09:00:00.000Z"),
              updatedAt: new Date("2026-07-07T09:45:00.000Z"),
              idempotencyKey: "alice-main-key",
            },
            {
              id: id.sessionAliceBtw,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "Why this passage?",
              origin: {
                kind: "answer",
                session_id: id.sessionAliceMain,
                exchange_id: uuid(EX_1),
                passage: {
                  quote: "concrete passage",
                  context: "Start with a concrete passage",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-07T09:20:00.000Z"),
              updatedAt: new Date("2026-07-07T09:21:00.000Z"),
            },
            {
              id: id.sessionBob,
              vaultId: id.vaultAlpha,
              userId: id.bob,
              query: "What should editors review first?",
              origin: {
                kind: "document",
                doc_path: "raw/books/capital.md",
                origin_scope: "vault",
                passage: null,
              },
              createdAt: new Date("2026-07-08T10:00:00.000Z"),
              updatedAt: new Date("2026-07-08T10:15:00.000Z"),
              idempotencyKey: "bob-main-key",
            },
            {
              id: id.sessionNoMarkdown,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "Missing markdown sidecar",
              origin: {
                kind: "document",
                doc_path: "refs/test-fixture.md",
                origin_scope: "vault",
                passage: {
                  quote: "missing-sidecar",
                  context: "",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-09T10:00:00.000Z"),
              updatedAt: new Date("2026-07-09T10:00:00.000Z"),
              idempotencyKey: "missing-sidecar-key",
            },
            {
              id: id.sessionMalformed,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "Malformed event handling",
              origin: {
                kind: "document",
                doc_path: "refs/test-fixture.md",
                origin_scope: "vault",
                passage: {
                  quote: "malformed-events",
                  context: "",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-09T11:00:00.000Z"),
              updatedAt: new Date("2026-07-09T11:04:00.000Z"),
              idempotencyKey: "malformed-events-key",
            },
          ]),
        )
        .pipe(Effect.orDie);
    }),
  );

  await writeVaultFile(
    id.vaultAlpha,
    "wiki/alpha-practice.md",
    "---\ntitle: alpha Practice\n---\n# Alpha Practice\n\nAlpha body.",
  );
  await writeVaultFile(
    id.vaultAlpha,
    "wiki/beta-theory.md",
    "---\ntitle: Beta Theory\n---\n# Beta Theory\n\nBeta body.",
  );
  await writeVaultFile(
    id.vaultAlpha,
    "archive/archived-essay.md",
    "---\ntitle: Archived Essay\n---\n# Archived Essay\n\nArchived body.",
  );
  await writeVaultFile(
    id.vaultAlpha,
    "wiki/orphan-on-disk.md",
    "---\ntitle: Orphan\n---\n# Orphan\n\nNo registry row.",
  );
  await writeVaultFile(
    id.vaultAlpha,
    "raw/books/capital.md",
    "---\ntitle: Capital Volume\n---\n# Capital\n\nCapital body.",
  );
  await writeVaultFile(
    id.vaultAlpha,
    "raw/books/encoded title.md",
    "---\ntitle: Encoded Title\n---\nEncoded path body.",
  );
  await writeSessionFixture(id.vaultAlpha, `sessions/${id.sessionAliceOlder}.jsonl`, [
    replyNode(
      "00000000-0000-4000-8000-000000000111",
      "00000000-0000-4000-8000-000000000211",
      "Earlier organizing question",
      "Earlier answer.",
      "2026-07-06T08:05:00.000Z",
    ),
  ]);
  await writeSessionFixture(id.vaultAlpha, `sessions/${id.sessionAliceMain}.jsonl`, [
    replyNode(
      "00000000-0000-4000-8000-000000000102",
      EX_1,
      "How should study circles use source material?",
      "Start with a concrete passage, then ask what claim it supports.",
      "2026-07-07T09:10:00.000Z",
      {
        sources: [
          {
            label: "Alpha Practice",
            type: "article",
            document_id: id.articleAlpha,
            title: null,
            scope: null,
            path: null,
            thinking: "Use the article as a shared reference point.",
            ranges: [{ start: 0, end: 2 }],
            full: false,
          },
          {
            label: "Capital Volume",
            type: "raw",
            document_id: id.sourceBook,
            title: null,
            scope: null,
            path: null,
            thinking: "Raw source grounds the discussion.",
            ranges: [{ start: 3, end: 4 }],
            full: true,
          },
          {
            label: "Search: pedagogy",
            type: "search",
            document_id: null,
            title: null,
            scope: null,
            path: null,
            thinking: null,
          },
          {
            label: "Prior query",
            type: "query",
            document_id: null,
            title: null,
            scope: null,
            path: null,
            thinking: "Compare against previous framing.",
          },
          {
            label: "Linked articles",
            type: "links",
            document_id: null,
            title: null,
            scope: null,
            path: null,
            thinking: "Trace adjacent topics.",
          },
        ],
      },
    ),
    replyNode(
      "00000000-0000-4000-8000-000000000105",
      EX_2,
      "What should the facilitator write down?",
      "Record the passage, the claim, and unresolved questions.",
      "2026-07-07T09:45:00.000Z",
      { parentReplyId: "00000000-0000-4000-8000-000000000102" },
    ),
  ]);
  await writeVaultFile(
    id.vaultAlpha,
    `sessions/${id.sessionAliceMain}.md`,
    "# Stored Session Markdown\n\nThis came from the sidecar.\n",
  );
  await writeSessionFixture(
    id.vaultAlpha,
    `sessions/${id.sessionAliceBtw}.jsonl`,
    [
      replyNode(
        "00000000-0000-4000-8000-000000000103",
        EX_1_BTW_1,
        "Why this passage?",
        "It gives the group something specific to test.",
        "2026-07-07T09:20:00.000Z",
      ),
      replyNode(
        "00000000-0000-4000-8000-000000000104",
        EX_1_BTW_2,
        "How do we avoid over-reading it?",
        "Keep claims proportional to the evidence.",
        "2026-07-07T09:21:00.000Z",
        { parentReplyId: "00000000-0000-4000-8000-000000000103" },
      ),
    ],
    { session_id: id.sessionAliceMain, reply_id: uuid("00000000-0000-4000-8000-000000000102") },
  );
  await writeSessionFixture(id.vaultAlpha, `sessions/${id.sessionBob}.jsonl`, [
    replyNode(
      "00000000-0000-4000-8000-000000000112",
      "00000000-0000-4000-8000-000000000212",
      "What should editors review first?",
      "Start with sources that already have provenance.",
      "2026-07-08T10:15:00.000Z",
    ),
  ]);
  await writeSessionFixture(id.vaultAlpha, `sessions/${id.sessionNoMarkdown}.jsonl`, [
    replyNode(
      "00000000-0000-4000-8000-000000000113",
      "00000000-0000-4000-8000-000000000213",
      "Missing markdown sidecar",
      "Derived without a sidecar.",
      "2026-07-09T10:00:00.000Z",
    ),
  ]);
  await writeSessionFixture(id.vaultAlpha, `sessions/${id.sessionMalformed}.jsonl`, [
    replyNode(
      "00000000-0000-4000-8000-000000000201",
      EX_GOOD,
      "Malformed event handling",
      "The first event is valid.",
      "2026-07-09T11:01:00.000Z",
    ),
  ]);
  const malformed = historyFile(id.sessionMalformed);
  await writeFile(malformed, `${await readFile(malformed, "utf8")}{not valid json}\n`, "utf8");

  return {
    aliceToken: await issueToken(id.alice),
    bobToken: await issueToken(id.bob),
    malloryToken: await issueToken(id.mallory),
    aliceApiKey,
  };
};

const rawApi = async (
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
  signal?: AbortSignal,
) => {
  const headers = new Headers();
  if (bearer !== undefined) {
    for (const [name, value] of Object.entries(authHeaders(bearer))) headers.set(name, value);
  }
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  return fetch(`${currentState().started.url}/v1${path}`, {
    method,
    headers,
    signal,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
};

const api = async (
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
): Promise<ApiResponse> => {
  const response = await rawApi(method, path, bearer, body);
  const text = await response.text();
  const parsed = text === "" ? undefined : (JSON.parse(text) as unknown);
  return { status: response.status, body: parsed, text };
};

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

const asPage = (value: unknown): PageBody => {
  const record = asRecord(value);
  const items = record.items;
  const pagination = asRecord(record.pagination);
  if (!Array.isArray(items)) {
    throw new Error("expected page items");
  }
  return {
    items,
    pagination: {
      limit: Number(pagination.limit),
      offset: Number(pagination.offset),
      total: Number(pagination.total),
    },
  };
};

const itemRecords = (page: PageBody) => page.items.map(asRecord);

const asArray = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value;
};

describe("read-only HTTP integration", () => {
  beforeAll(async () => {
    await resetWorkflowQueue();
    state = await buildTestState();
  });

  beforeEach(async () => {
    afterHistoryRead = undefined;
    pdfRenders = 0;
    pdfWait = null;
    currentState().clock.set(initialTime);
    await resetDatabase();
    await resetStorage();
    fixture = await seedFixtures();
  });

  afterAll(async () => {
    const current = state;
    state = undefined;
    fixture = undefined;
    if (current !== undefined) {
      await current.started.close();
      await rm(current.storageRoot, { recursive: true, force: true });
    }
  });

  it("lists caller vaults with roles, API-key access, and pagination validation", async () => {
    const { aliceToken, aliceApiKey: rawKey } = currentFixture();
    const listed = await api("GET", "/vaults", aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const vaultItems = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 2 });
    expect(vaultItems.map((vault) => vault.id)).toEqual([id.vaultBeta, id.vaultAlpha]);
    expect(asRecord(listed.body).roles).toEqual({
      [id.vaultAlpha]: "owner",
      [id.vaultBeta]: "viewer",
    });

    const withApiKey = await api("GET", "/vaults?limit=1", rawKey);
    expect(withApiKey.status).toBe(200);
    expect(asPage(withApiKey.body).items).toHaveLength(1);

    const zero = await api("GET", "/vaults?limit=0", aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 2 },
    });

    const cap = await api("GET", "/vaults?limit=200", aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", "/vaults?offset=99", aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 2 },
    });

    const overCap = await api("GET", "/vaults?limit=201", aliceToken);
    expect(overCap.status).toBe(422);
    expect(overCap.body).toMatchObject({ detail: "Invalid query parameters" });

    const unauthenticated = await api("GET", "/vaults");
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.body).toMatchObject({ detail: "Invalid credentials" });
  });

  it("reads vault detail and collapses non-member and unknown vaults to 403", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const detail = await api("GET", `/vaults/${id.vaultAlpha}`, aliceToken);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: id.vaultAlpha,
      name: "Alpha Vault",
      role: "owner",
      member_count: 2,
      article_count: 3,
    });

    const viewerDetail = await api("GET", `/vaults/${id.vaultBeta}`, aliceToken);
    expect(viewerDetail.status).toBe(200);
    expect(asRecord(viewerDetail.body).role).toBe("viewer");

    const existingNotMine = await api("GET", `/vaults/${id.vaultAlpha}`, malloryToken);
    expect(existingNotMine.status).toBe(403);
    expect(existingNotMine.body).toMatchObject({ detail: "Not a member of this vault" });

    const unknown = await api("GET", `/vaults/${id.unknownVault}`, malloryToken);
    expect(unknown.status).toBe(403);
    expect(unknown.body).toMatchObject({ detail: "Not a member of this vault" });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}`);
    expect(unauthenticated.status).toBe(401);
  });

  it("reads default vault config with member guard", async () => {
    const { bobToken, malloryToken } = currentFixture();
    const config = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(config.status).toBe(200);
    expect(config.body).toEqual({
      thematic_hint: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(
      id.vaultAlpha,
      "config.yaml",
      "thematic_hint: Prefer movement-level topics.\nkinds:\n  - movement\n  - debate\nweb_search: false\n",
    );
    const customConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(customConfig.status).toBe(200);
    expect(customConfig.body).toEqual({
      thematic_hint: "Prefer movement-level topics.",
      kinds: ["movement", "debate"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "thematic_hint: ''\nkinds: []\n");
    const emptyConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(emptyConfig.status).toBe(200);
    expect(emptyConfig.body).toEqual({
      thematic_hint: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "thematic_hint:\nkinds:\n");
    const nullConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(nullConfig.status).toBe(200);
    expect(nullConfig.body).toEqual({
      thematic_hint: "",
      kinds: ["person", "event", "organization", "concept"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "kinds:\n  - movement\n");
    const partialConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(partialConfig.status).toBe(200);
    expect(partialConfig.body).toEqual({
      thematic_hint: "",
      kinds: ["movement"],
    });

    await writeVaultFile(id.vaultAlpha, "config.yaml", "kinds: [movement\n");
    const malformedConfig = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
    expect(malformedConfig.status).toBe(422);

    for (const [text, problem] of [
      ["- movement\n", "Expected object | null"],
      ["kinds: movement\n", 'Expected array | null\n  at ["kinds"]'],
      ["web_search: sometimes\n", 'Expected boolean | null\n  at ["web_search"]'],
      ["metadata:\n  region:\n    type: number\n", '"string" | "list"'],
    ] as const) {
      await writeVaultFile(id.vaultAlpha, "config.yaml", text);
      const invalid = await api("GET", `/vaults/${id.vaultAlpha}/config`, bobToken);
      expect(invalid.status).toBe(422);
      expect(invalid.body).toMatchObject({
        detail: expect.stringContaining(`This vault's config.yaml is invalid: `),
      });
      expect(JSON.stringify(invalid.body)).toContain(JSON.stringify(problem).slice(1, -1));
      const queried = await api("POST", `/vaults/${id.vaultAlpha}/raw/sources/query`, bobToken, {});
      expect(queried.status).toBe(422);
    }

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/config`, malloryToken);
    expect(nonMember.status).toBe(403);
    expect(nonMember.body).toMatchObject({
      detail: "Only vault members can perform this action",
    });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/config`);
    expect(unauthenticated.status).toBe(401);
  });

  it("lists members only for owners with email sort and pagination validation", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/members`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 2 });
    expect(itemRecords(page)).toEqual([
      { user_id: id.alice, email: "alice@example.com", role: "owner" },
      { user_id: id.bob, email: "bob@example.com", role: "editor" },
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body).pagination).toEqual({ limit: 0, offset: 0, total: 2 });
    expect(asPage(zero.body).items).toEqual([]);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/members?offset=9`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/members?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const editorDenied = await api("GET", `/vaults/${id.vaultAlpha}/members`, bobToken);
    expect(editorDenied.status).toBe(403);
    expect(editorDenied.body).toMatchObject({
      detail: "Only vault owners can perform this action",
    });

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/members`);
    expect(unauthenticated.status).toBe(401);
  });

  it("lists wiki articles alphabetically, filters archived/index/run rows, and enforces authz", async () => {
    const { aliceToken, malloryToken, aliceApiKey: rawKey } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/wiki`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const articles = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 3 });
    expect(articles.map((article) => article.slug)).toEqual([
      "alpha-practice",
      "beta-theory",
      "gamma-lines",
    ]);
    expect(articles.map((article) => article.file_path)).not.toContain("wiki/_index.md");
    expect(articles.map((article) => article.title)).not.toContain("Archived Essay");

    const byRun = await api("GET", `/vaults/${id.vaultAlpha}/wiki?run=${id.runAlpha}`, aliceToken);
    expect(byRun.status).toBe(200);
    expect(itemRecords(asPage(byRun.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
      "gamma-lines",
    ]);

    const withApiKey = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=1`, rawKey);
    expect(withApiKey.status).toBe(200);
    expect(asPage(withApiKey.body).items).toHaveLength(1);

    const byTitle = await api("GET", `/vaults/${id.vaultAlpha}/wiki?contains=BETA`, aliceToken);
    expect(byTitle.status).toBe(200);
    expect(itemRecords(asPage(byTitle.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
    ]);
    expect(asPage(byTitle.body).pagination.total).toBe(1);

    const byPrecis = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?contains=gamma%20precis`,
      aliceToken,
    );
    expect(byPrecis.status).toBe(200);
    expect(itemRecords(asPage(byPrecis.body)).map((article) => article.slug)).toEqual([
      "gamma-lines",
    ]);

    const noMatch = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?contains=nonexistent`,
      aliceToken,
    );
    expect(noMatch.status).toBe(200);
    expect(asPage(noMatch.body).items).toEqual([]);

    const byTag = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=practice`, aliceToken);
    expect(byTag.status).toBe(200);
    expect(itemRecords(asPage(byTag.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
    ]);
    expect(asPage(byTag.body).pagination.total).toBe(1);

    const byTagCase = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=THEORY`, aliceToken);
    expect(byTagCase.status).toBe(200);
    expect(itemRecords(asPage(byTagCase.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
    ]);

    const tagComposed = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?tag=practice&run=${id.runAlpha}`,
      aliceToken,
    );
    expect(tagComposed.status).toBe(200);
    expect(itemRecords(asPage(tagComposed.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
    ]);

    const tagNoMatch = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=absent`, aliceToken);
    expect(tagNoMatch.status).toBe(200);
    expect(asPage(tagNoMatch.body).items).toEqual([]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body).pagination).toEqual({ limit: 0, offset: 0, total: 3 });
    expect(asPage(zero.body).items).toEqual([]);

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/wiki?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/wiki`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/wiki`);
    expect(unauthenticated.status).toBe(401);
  });

  it("lists recent wiki articles by updated time with pagination boundaries", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const recent = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent`, aliceToken);
    expect(recent.status).toBe(200);
    expect(itemRecords(asPage(recent.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
      "alpha-practice",
      "gamma-lines",
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 3 },
    });

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 3 },
    });

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent`);
    expect(unauthenticated.status).toBe(401);
  });

  it("reads document bodies from storage with registry lookup, archived fallback, encoding, and authz", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const wikiDoc = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/alpha-practice.md`,
      aliceToken,
    );
    expect(wikiDoc.status).toBe(200);
    expect(wikiDoc.body).toMatchObject({
      body: "# Alpha Practice\n\nAlpha body.",
      archived: false,
      superseded_by: null,
      article: {
        kind: "wiki",
        id: id.articleAlpha,
        file_path: "wiki/alpha-practice.md",
        slug: "alpha-practice",
        tags: ["practice"],
      },
    });

    const encodedSlash = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki%2Falpha-practice.md`,
      aliceToken,
    );
    expect(encodedSlash.status).toBe(200);
    expect(asRecord(asRecord(encodedSlash.body).article).file_path).toBe("wiki/alpha-practice.md");

    const rawDoc = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/books/capital.md`,
      aliceToken,
    );
    expect(rawDoc.status).toBe(200);
    expect(rawDoc.body).toMatchObject({
      body: "# Capital\n\nCapital body.",
      article: {
        kind: "source",
        id: id.sourceBook,
        file_path: "raw/books/capital.md",
        title: "Capital Volume",
        derived_extras: { tradition: "marxist" },
      },
    });

    const encodedSpace = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/books/encoded%20title.md`,
      aliceToken,
    );
    expect(encodedSpace.status).toBe(200);
    expect(encodedSpace.body).toMatchObject({
      body: "Encoded path body.",
      article: {
        kind: "source",
        file_path: "raw/books/encoded title.md",
      },
    });

    const archived = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/archived-essay.md`,
      aliceToken,
    );
    expect(archived.status).toBe(200);
    expect(archived.body).toMatchObject({
      body: "# Archived Essay\n\nArchived body.",
      archived: true,
      superseded_by: "beta-theory",
      article: {
        kind: "wiki",
        id: id.articleArchived,
        file_path: "archive/archived-essay.md",
        slug: "archive/archived-essay",
      },
    });

    const dbRowWithoutFile = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/articles/organization.md`,
      aliceToken,
    );
    expect(dbRowWithoutFile.status).toBe(404);
    expect(dbRowWithoutFile.body).toMatchObject({
      detail: "Document not found: raw/articles/organization.md",
    });

    const fileWithoutRow = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/orphan-on-disk.md`,
      aliceToken,
    );
    expect(fileWithoutRow.status).toBe(404);
    expect(fileWithoutRow.body).toMatchObject({
      detail: "Document not found: wiki/orphan-on-disk.md",
    });

    const invalid = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/%5Cbad.md`,
      aliceToken,
    );
    expect(invalid.status).toBe(400);

    const nonMember = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/alpha-practice.md`,
      malloryToken,
    );
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/alpha-practice.md`,
    );
    expect(unauthenticated.status).toBe(401);
  });

  it("reads chunk ranges with inclusive slicing, the 100 chunk cap, and authz", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const cappedQuery = new URLSearchParams({
      path: "raw/books/capital.md",
      start: "0",
      end: "200",
    });
    const capped = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${cappedQuery.toString()}`,
      aliceToken,
    );
    expect(capped.status).toBe(200);
    const cappedChunks = asArray(capped.body).map(asRecord);
    expect(cappedChunks).toHaveLength(100);
    expect(cappedChunks[0]).toMatchObject({
      path: "raw/books/capital.md",
      chunk_index: 0,
      heading: "Opening",
      body: "Capital chunk 0",
      content_hash: "chunk-hash-0",
    });
    expect(cappedChunks.at(-1)).toMatchObject({ chunk_index: 99 });

    const tailQuery = new URLSearchParams({
      path: "raw/books/capital.md",
      start: "100",
      end: "200",
    });
    const tail = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${tailQuery.toString()}`,
      aliceToken,
    );
    expect(tail.status).toBe(200);
    expect(asArray(tail.body).map((chunk) => asRecord(chunk).chunk_index)).toEqual([
      100, 101, 102, 103, 104,
    ]);

    const inverted = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=7&end=3`,
      aliceToken,
    );
    expect(inverted.status).toBe(200);
    expect(inverted.body).toEqual([]);

    const missingPath = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fmissing.md&start=0&end=3`,
      aliceToken,
    );
    expect(missingPath.status).toBe(200);
    expect(missingPath.body).toEqual([]);

    const negativeStart = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=-1&end=1`,
      aliceToken,
    );
    expect(negativeStart.status).toBe(200);
    expect(
      (negativeStart.body as ReadonlyArray<{ chunk_index: number }>).map(
        (chunk) => chunk.chunk_index,
      ),
    ).toEqual([0, 1]);

    const invalidQuery = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=0`,
      aliceToken,
    );
    expect(invalidQuery.status).toBe(422);

    const nonMember = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${cappedQuery.toString()}`,
      malloryToken,
    );
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${cappedQuery.toString()}`,
    );
    expect(unauthenticated.status).toBe(401);
  });

  it("returns each wiki paragraph with the footnotes it cites, read from the article file", async () => {
    const { aliceToken } = currentFixture();
    await writeVaultFile(
      id.vaultAlpha,
      "wiki/alpha-practice.md",
      [
        "---",
        "title: alpha Practice",
        "---",
        "# Alpha Practice",
        "",
        "Alpha grew[^1].",
        "",
        "Then it spread[^2][^1].",
        "",
        "---",
        "",
        '[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
        '[^2]: [Source B](raw/books/capital.md) — "spread"',
        "",
      ].join("\n"),
    );
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.vault(id.vaultAlpha).write((d) =>
          d.insert(searchIndex).values(
            ["Alpha grew[^1].", "Then it spread[^2][^1]."].map((body, chunkIndex) => ({
              path: "wiki/alpha-practice.md",
              chunkIndex,
              heading: "Alpha Practice",
              body,
              contentHash: `alpha-${chunkIndex}`,
            })),
          ),
        ),
      ),
    );
    const response = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=wiki%2Falpha-practice.md&start=0&end=5`,
      aliceToken,
    );
    expect(response.status).toBe(200);
    expect(asArray(response.body).map((chunk) => asRecord(chunk).body)).toEqual([
      'Alpha grew[^1].\n\n[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
      'Then it spread[^2][^1].\n\n[^2]: [Source B](raw/books/capital.md) — "spread"\n[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
    ]);
  });

  it("reads live wiki links with archived exclusions, 404s non-wiki paths, and enforces authz", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const alphaQuery = new URLSearchParams({ path: "wiki/alpha-practice.md" });
    const alphaLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${alphaQuery.toString()}`,
      aliceToken,
    );
    expect(alphaLinks.status).toBe(200);
    expect(alphaLinks.body).toEqual({
      outgoing: [
        {
          file_path: "wiki/beta-theory.md",
          title: "Beta Theory",
          precis: "Beta precis",
          updated_at: "2026-07-09T12:00:00.000Z",
          slug: "beta-theory",
        },
      ],
      incoming: [
        {
          file_path: "wiki/gamma-lines.md",
          title: "gamma Lines",
          precis: "Gamma precis",
          updated_at: "2026-07-08T12:00:00.000Z",
          slug: "gamma-lines",
        },
      ],
      related: [
        {
          file_path: "wiki/beta-theory.md",
          title: "Beta Theory",
          precis: "Beta precis",
          updated_at: "2026-07-09T12:00:00.000Z",
          slug: "beta-theory",
        },
      ],
    });

    const betaQuery = new URLSearchParams({ path: "wiki/beta-theory.md" });
    const betaLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${betaQuery.toString()}`,
      aliceToken,
    );
    expect(betaLinks.status).toBe(200);
    expect(betaLinks.body).toMatchObject({
      outgoing: [],
      incoming: [{ file_path: "wiki/alpha-practice.md" }],
      related: [],
    });

    const rawQuery = new URLSearchParams({ path: "raw/books/capital.md" });
    const rawLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${rawQuery.toString()}`,
      aliceToken,
    );
    expect(rawLinks.status).toBe(404);
    expect(rawLinks.body).toMatchObject({ detail: "Not a wiki article: raw/books/capital.md" });

    const archivedQuery = new URLSearchParams({ path: "archive/archived-essay.md" });
    const archivedLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${archivedQuery.toString()}`,
      aliceToken,
    );
    expect(archivedLinks.status).toBe(404);

    const nonMember = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${alphaQuery.toString()}`,
      malloryToken,
    );
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${alphaQuery.toString()}`,
    );
    expect(unauthenticated.status).toBe(401);
  });

  it("lists sessions self-scoped to the caller with pagination and authz", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const sessions = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 5 });
    expect(sessions.map((session) => session.id)).toEqual([
      id.sessionMalformed,
      id.sessionNoMarkdown,
      id.sessionAliceMain,
      id.sessionAliceBtw,
      id.sessionAliceOlder,
    ]);
    expect(sessions[3]).toMatchObject({
      origin: {
        kind: "answer",
        session_id: id.sessionAliceMain,
        passage: { quote: "concrete passage" },
      },
      origin_title: "How should study circles use source material?",
    });
    expect(sessions[4]).toMatchObject({
      id: id.sessionAliceOlder,
      query: "Earlier organizing question",
      user_id: id.alice,
      created_at: "2026-07-06T08:00:00.000Z",
      updated_at: "2026-07-06T08:05:00.000Z",
      origin: null,
    });

    const secondPage = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions?limit=1&offset=1`,
      aliceToken,
    );
    expect(secondPage.status).toBe(200);
    expect(itemRecords(asPage(secondPage.body)).map((session) => session.id)).toEqual([
      id.sessionNoMarkdown,
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/sessions?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 5 },
    });

    const bobList = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, bobToken);
    expect(bobList.status).toBe(200);
    expect(asPage(bobList.body).pagination).toEqual({ limit: 50, offset: 0, total: 1 });
    expect(itemRecords(asPage(bobList.body)).map((session) => session.id)).toEqual([id.sessionBob]);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/sessions?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 5 },
    });

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/sessions?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/sessions`);
    expect(unauthenticated.status).toBe(401);

    const bobVaultList = await api("GET", `/vaults/${id.vaultBeta}/sessions`, bobToken);
    expect(bobVaultList.status).toBe(200);
    expect(asPage(bobVaultList.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 0, total: 0 },
    });
  });

  it("serves document conversations at their origin and lists anchored ones too", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const docPath = "refs/article.md";
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(sessions).values([
              {
                id: sessionId("00000000-0000-4000-8000-00000000b007"),
                vaultId: id.vaultAlpha,
                userId: id.alice,
                query: "What does the anchored claim mean?",
                origin: {
                  kind: "document",
                  doc_path: docPath,
                  origin_scope: "personal",
                  passage: {
                    quote: "anchored claim",
                    context: "The anchored paragraph.",
                    section: null,
                    occurrence: 1,
                  },
                },
                createdAt: new Date("2026-07-10T08:00:00.000Z"),
                updatedAt: new Date("2026-07-10T08:10:00.000Z"),
              },
              {
                id: sessionId("00000000-0000-4000-8000-00000000b008"),
                vaultId: id.vaultAlpha,
                userId: id.alice,
                query: "Doc-initiated conversation",
                origin: {
                  kind: "document",
                  doc_path: docPath,
                  origin_scope: "personal",
                  passage: null,
                },
                createdAt: new Date("2026-07-10T09:00:00.000Z"),
                updatedAt: new Date("2026-07-10T09:05:00.000Z"),
              },
              {
                id: sessionId("00000000-0000-4000-8000-00000000b009"),
                vaultId: id.vaultAlpha,
                userId: id.bob,
                query: "Bob's anchored thread",
                origin: {
                  kind: "document",
                  doc_path: docPath,
                  origin_scope: "personal",
                  passage: {
                    quote: "bob claim",
                    context: "",
                    section: null,
                    occurrence: 1,
                  },
                },
                createdAt: new Date("2026-07-10T10:00:00.000Z"),
                updatedAt: new Date("2026-07-10T10:05:00.000Z"),
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b007.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000301",
          EX_ORIGIN_A,
          "What does the anchored claim mean?",
          "It anchors the discussion.",
          "2026-07-10T08:10:00.000Z",
        ),
      ],
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b008.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000302",
          EX_ORIGIN_P,
          "Doc-initiated conversation",
          "Plain conversation answer.",
          "2026-07-10T09:05:00.000Z",
        ),
      ],
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b009.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000303",
          "00000000-0000-4000-8000-000000000304",
          "Bob's anchored thread",
          "Private to Bob.",
          "2026-07-10T10:05:00.000Z",
        ),
      ],
    );

    const listed = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, aliceToken);
    expect(listed.status).toBe(200);
    const listedIds = itemRecords(asPage(listed.body)).map((session) => session.id);
    expect(listedIds).toContain("00000000-0000-4000-8000-00000000b008");
    expect(listedIds).toContain("00000000-0000-4000-8000-00000000b007");
    expect(listedIds).not.toContain("00000000-0000-4000-8000-00000000b009");

    const byOrigin = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      aliceToken,
    );
    expect(byOrigin.status).toBe(200);
    const details = asArray(byOrigin.body).map(asRecord);
    expect(details.map((detail) => asRecord(detail.session).id)).toEqual([
      "00000000-0000-4000-8000-00000000b007",
      "00000000-0000-4000-8000-00000000b008",
    ]);
    expect(asRecord(details[0]?.session)).toMatchObject({
      id: sessionId("00000000-0000-4000-8000-00000000b007"),
      user_id: id.alice,
      created_at: "2026-07-10T08:00:00.000Z",
      origin: {
        kind: "document",
        doc_path: docPath,
        origin_scope: "personal",
        passage: {
          quote: "anchored claim",
          context: "The anchored paragraph.",
          section: null,
          occurrence: 1,
        },
      },
    });
    expect(
      asArray(details[0]?.exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([EX_ORIGIN_A]);
    expect(
      asArray(details[1]?.exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([EX_ORIGIN_P]);

    const bobOrigin = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      bobToken,
    );
    expect(bobOrigin.status).toBe(200);
    expect(asArray(bobOrigin.body).map((detail) => asRecord(asRecord(detail).session).id)).toEqual([
      "00000000-0000-4000-8000-00000000b009",
    ]);

    const otherPath = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent("refs/other.md")}`,
      aliceToken,
    );
    expect(otherPath.status).toBe(200);
    expect(otherPath.body).toEqual([]);

    const nonMember = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      malloryToken,
    );
    expect(nonMember.status).toBe(403);
  });

  it("finds the owner's conversations across vaults without widening access", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const anchored = sessionId("00000000-0000-4000-8000-00000000b00a");
    const inBeta = sessionId("00000000-0000-4000-8000-00000000b00b");
    const anchoredExchange = "00000000-0000-4000-8000-00000000080b";
    const referenceId = uuid("00000000-0000-4000-8000-000000000901");
    const referencePath = `refs/workbook-${referenceId}.md`;
    const referenceFile = join(currentState().storageRoot, "users", id.alice, referencePath);
    await mkdir(dirname(referenceFile), { recursive: true });
    await writeFile(referenceFile, "---\nsource_type: document\n---\nA personal passage. ^p0\n");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) =>
          d.insert(userDocuments).values({
            id: referenceId,
            userId: id.alice,
            filePath: referencePath,
            fileHash: "reference-file",
            bodyHash: "reference-body",
            title: "Workbook reference",
            url: "https://example.com/workbook",
          }),
        );
        yield* db.account.write((d) =>
          d.insert(sessions).values([
            {
              id: anchored,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "What does the personal passage claim?",
              origin: {
                kind: "document",
                doc_path: referencePath,
                origin_scope: "personal",
                passage: {
                  quote: "personal passage",
                  context: "A personal passage.",
                  section: 0,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-12T08:00:00.000Z"),
              updatedAt: new Date("2026-07-12T08:05:00.000Z"),
            },
            {
              id: inBeta,
              vaultId: id.vaultBeta,
              userId: id.alice,
              query: "What does the Beta source say?",
              origin: {
                kind: "document",
                doc_path: "raw/books/beta.md",
                origin_scope: "vault",
                passage: null,
              },
              createdAt: new Date("2026-07-11T08:00:00.000Z"),
              updatedAt: new Date("2026-07-11T08:05:00.000Z"),
            },
          ]),
        );
        yield* db.account.write((d) =>
          d.insert(replies).values([
            {
              id: uuid("00000000-0000-4000-8000-000000000321"),
              vaultId: id.vaultAlpha,
              userId: id.alice,
              sessionId: anchored,
              status: "completed",
              answer: "It claims something **private**.[^1] Then more detail follows here.",
              request: {},
            },
            {
              id: uuid("00000000-0000-4000-8000-000000000322"),
              vaultId: id.vaultBeta,
              userId: id.alice,
              sessionId: inBeta,
              status: "failed",
              answer: "A partial answer.",
              error: "Generation failed",
              request: {},
            },
          ]),
        );
      }),
    );
    await writeSessionFixture(id.vaultAlpha, `sessions/${anchored}.jsonl`, [
      replyNode(
        "00000000-0000-4000-8000-000000000311",
        anchoredExchange,
        "What does the personal passage claim?",
        "It claims something private.",
        "2026-07-12T08:05:00.000Z",
      ),
    ]);
    await writeSessionFixture(id.vaultBeta, `sessions/${inBeta}.jsonl`, [
      replyNode(
        "00000000-0000-4000-8000-000000000312",
        "00000000-0000-4000-8000-00000000080c",
        "What does the Beta source say?",
        "An answer drawn from Beta.",
        "2026-07-11T08:05:00.000Z",
      ),
    ]);
    const conversations = async (bearer?: string, query = "") => {
      const response = await api("GET", `/me/conversations${query}`, bearer);
      return {
        status: response.status,
        text: response.text,
        page: response.status === 200 ? asPage(response.body) : undefined,
      };
    };

    const found = await conversations(aliceToken);
    expect(found.page?.pagination).toEqual({ limit: 50, offset: 0, total: 7 });
    const [first, second] = itemRecords(found.page!);
    expect(first).toMatchObject({
      id: anchored,
      vault_id: id.vaultAlpha,
      vault_name: "Alpha Vault",
      user_id: id.alice,
      origin: {
        kind: "document",
        doc_path: referencePath,
        origin_scope: "personal",
        passage: { quote: "personal passage", section: 0, occurrence: 1 },
      },
      origin_title: "Workbook reference",
      answer_excerpt: "It claims something private. Then more detail follows here.",
    });
    expect(second).toMatchObject({
      id: inBeta,
      vault_id: id.vaultBeta,
      vault_name: "Beta Vault",
      origin_title: "Beta Source",
      answer_excerpt: null,
    });

    const reopened = await api(
      "GET",
      `/vaults/${first?.vault_id}/sessions/${anchored}`,
      aliceToken,
    );
    expect(reopened.status).toBe(200);
    expect(
      asArray(asRecord(reopened.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([anchoredExchange]);
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/sessions/${anchored}`, aliceToken)).status,
    ).toBe(404);

    const references = await api("GET", "/me/refs", aliceToken);
    expect(itemRecords(asPage(references.body)).map((reference) => reference.id)).toEqual([
      referenceId,
    ]);
    const referencePage = `/me/refs/doc?path=${encodeURIComponent(referencePath)}`;
    expect((await api("GET", referencePage, aliceToken)).status).toBe(200);

    const bob = await conversations(bobToken);
    expect(itemRecords(bob.page!).map((session) => session.id)).toEqual([id.sessionBob]);
    expect(
      (await api("GET", `/vaults/${id.vaultAlpha}/sessions/${anchored}`, bobToken)).status,
    ).toBe(404);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      404,
    );
    expect((await api("GET", referencePage, bobToken)).status).toBe(404);
    expect((await conversations(malloryToken)).page).toEqual({
      items: [],
      pagination: { limit: 50, offset: 0, total: 0 },
    });
    expect((await conversations()).status).toBe(401);

    const created = await api("POST", "/auth/api-keys", aliceToken, {
      label: "alpha reader",
      vault_ids: [id.vaultAlpha],
      can_ask: false,
      can_change: false,
    });
    const scoped = await conversations(String(asRecord(created.body).raw_key));
    expect(scoped.page?.pagination.total).toBe(6);
    expect(itemRecords(scoped.page!).map((session) => session.vault_id)).not.toContain(
      id.vaultBeta,
    );

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vaultBeta)
          .write((d) =>
            d
              .delete(vaultMemberships)
              .where(eq(vaultMemberships.id, uuid("00000000-0000-4000-8000-000000000704"))),
          );
      }),
    );
    const afterLoss = await conversations(aliceToken);
    expect(afterLoss.page?.pagination.total).toBe(7);
    expect(itemRecords(afterLoss.page!).find((session) => session.id === inBeta)).toMatchObject({
      vault_id: id.vaultBeta,
      vault_name: "Beta Vault",
      origin: { kind: "document", doc_path: "raw/books/beta.md" },
      origin_title: "Beta Source",
    });
    expect(itemRecords(afterLoss.page!).find((session) => session.id === anchored)).toMatchObject({
      vault_name: "Alpha Vault",
    });
    const kept = await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, aliceToken);
    expect(kept.status).toBe(200);
    expect(asRecord(asRecord(kept.body).session)).toMatchObject({ origin_title: "Beta Source" });
    expect(
      asArray(asRecord(kept.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.answer),
    ).toEqual(["An answer drawn from Beta."]);
    const exported = await rawApi(
      "POST",
      `/vaults/${id.vaultBeta}/sessions/${inBeta}/export`,
      aliceToken,
      { format: "markdown" },
    );
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain("An answer drawn from Beta.");
    expect(
      (
        await api("POST", `/vaults/${id.vaultBeta}/replies`, aliceToken, {
          question: "A follow-up after losing access",
          reply_id: "00000000-0000-4000-8000-000000000321",
          exchange_id: "00000000-0000-4000-8000-000000000322",
          session: { kind: "existing", id: inBeta },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(
          "GET",
          `/vaults/${id.vaultBeta}/sessions/by-origin?doc_path=raw%2Fbooks%2Fbeta.md`,
          aliceToken,
        )
      ).status,
    ).toBe(403);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions`, aliceToken)).status).toBe(403);
    expect(
      (await api("POST", "/shares", aliceToken, { subject_kind: "session", subject_id: inBeta }))
        .status,
    ).toBe(404);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      404,
    );
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/sessions/${id.sessionBob}`, aliceToken)).status,
    ).toBe(403);
    const scopedAfterLoss = await api(
      "GET",
      `/vaults/${id.vaultBeta}/sessions/${inBeta}`,
      String(asRecord(created.body).raw_key),
    );
    expect(scopedAfterLoss.status).toBe(403);
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/doc?path=raw%2Fbooks%2Fbeta.md`, aliceToken))
        .status,
    ).toBe(403);
    expect(await readFile(historyFile(inBeta), "utf8")).toContain("An answer drawn from Beta.");
    expect((await conversations(aliceToken, "?limit=1&offset=0")).page?.items).toHaveLength(1);
    expect((await conversations(aliceToken, "?limit=201")).status).toBe(422);
    const searched = async (search: string, bearer = aliceToken) =>
      itemRecords(
        (await conversations(bearer, `?limit=50&offset=0&search=${encodeURIComponent(search)}`))
          .page!,
      ).map((session) => session.id);
    expect(await searched("PERSONAL PASSAGE")).toEqual([anchored]);
    expect(await searched("beta source say")).toEqual([inBeta]);
    expect(await searched("  study circles ")).toEqual([id.sessionAliceMain]);
    expect(await searched("concrete passage")).toEqual([id.sessionAliceBtw]);
    expect(await searched("no such conversation")).toEqual([]);
    expect(await searched("%")).toEqual([]);
    expect(await searched("personal passage", bobToken)).toEqual([]);
    expect(
      (await conversations(aliceToken, "?limit=1&offset=0&search=passage")).page?.pagination,
    ).toMatchObject({ limit: 1, total: 2 });
    expect((await conversations(aliceToken, `?search=${"x".repeat(201)}`)).status).toBe(422);

    expect((await api("DELETE", `/vaults/${id.vaultBeta}`, bobToken)).status).toBe(204);
    const afterDeletion = await conversations(aliceToken);
    expect(afterDeletion.page?.pagination.total).toBe(7);
    expect(itemRecords(afterDeletion.page!).find((session) => session.id === inBeta)).toMatchObject(
      { vault_id: id.vaultBeta, vault_name: null, origin_title: null },
    );
    const outlived = await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, aliceToken);
    expect(outlived.status).toBe(200);
    expect(
      asArray(asRecord(outlived.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.answer),
    ).toEqual(["An answer drawn from Beta."]);
    expect(await readFile(historyFile(inBeta), "utf8")).toContain("An answer drawn from Beta.");
    expect(
      (
        await api("POST", `/vaults/${id.vaultBeta}/replies`, aliceToken, {
          question: "A follow-up after the vault is gone",
          reply_id: "00000000-0000-4000-8000-000000000323",
          exchange_id: "00000000-0000-4000-8000-000000000324",
          session: { kind: "existing", id: inBeta },
        })
      ).status,
    ).toBe(403);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      403,
    );
  });

  it("deletes an owned conversation with its notes, history files and share links, and nothing else", async () => {
    const { aliceToken, bobToken, malloryToken, aliceApiKey: rawKey } = currentFixture();
    const remove = (session: string, bearer?: string) =>
      api("DELETE", `/me/conversations/${session}`, bearer);
    const shared = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: id.sessionAliceMain,
    });
    expect(shared.status).toBe(201);
    const token = String(asRecord(shared.body).token);
    expect((await api("GET", `/public/shares/${token}`)).status).toBe(200);
    const files = [id.sessionAliceMain, id.sessionAliceBtw, id.sessionAliceOlder, id.sessionBob];
    const present = () =>
      Promise.all(
        files.map((session) =>
          readFile(
            session === id.sessionBob
              ? join(
                  currentState().storageRoot,
                  "users",
                  id.bob,
                  "conversations",
                  `${session}.jsonl`,
                )
              : historyFile(session),
          ).then(
            () => true,
            () => false,
          ),
        ),
      );
    expect(await present()).toEqual([true, true, true, true]);

    expect((await remove(id.sessionAliceMain)).status).toBe(401);
    expect((await remove(id.sessionAliceMain, bobToken)).status).toBe(404);
    expect((await remove(id.sessionAliceMain, malloryToken)).status).toBe(404);
    expect((await remove("00000000-0000-4000-8000-00000000b0ff", aliceToken)).status).toBe(404);
    expect((await remove("not-a-session", aliceToken)).status).toBe(422);
    const readOnly = await api("POST", "/auth/api-keys", aliceToken, {
      label: "reader",
      can_ask: false,
      can_change: false,
    });
    expect(
      (await remove(id.sessionAliceMain, String(asRecord(readOnly.body).raw_key))).status,
    ).toBe(403);
    const elsewhere = await api("POST", "/auth/api-keys", aliceToken, {
      label: "beta only",
      vault_ids: [id.vaultBeta],
    });
    expect(
      (await remove(id.sessionAliceMain, String(asRecord(elsewhere.body).raw_key))).status,
    ).toBe(403);
    expect(await present()).toEqual([true, true, true, true]);

    const { accepted } = await acceptReadReply();
    const busy = await remove(id.sessionAliceMain, aliceToken);
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({
      detail: "Stop the reply in progress before deleting this conversation",
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) => d.delete(replies).where(eq(replies.id, accepted.reply_id)));
      }),
    );

    const mcp = await openMcp(currentState().started.url, rawKey);
    const listedByTool = asRecord(
      asRecord((await mcp.call("list_conversations", { search: "study circles" })).result)
        .structuredContent,
    );
    expect(listedByTool).toEqual(
      (await api("GET", "/me/conversations?limit=50&offset=0&search=study%20circles", aliceToken))
        .body,
    );
    expect(itemRecords(asPage(listedByTool)).map((session) => session.id)).toEqual([
      id.sessionAliceMain,
    ]);
    const removedByTool = asRecord(
      (await mcp.call("delete_conversation", { session_id: id.sessionAliceOlder })).result,
    );
    expect(removedByTool.structuredContent).toEqual({ session_id: id.sessionAliceOlder });
    expect(
      asRecord((await mcp.call("delete_conversation", { session_id: id.sessionAliceOlder })).result)
        .isError,
    ).toBe(true);
    expect((await remove(id.sessionAliceMain, rawKey)).status).toBe(204);
    expect(await present()).toEqual([false, false, false, true]);
    expect((await api("GET", sessionPath(), aliceToken)).status).toBe(404);
    expect((await api("GET", sessionPath(id.sessionAliceBtw), aliceToken)).status).toBe(404);
    expect((await api("GET", `/public/shares/${token}`)).status).toBe(404);
    const remaining = itemRecords(
      asPage((await api("GET", "/me/conversations", aliceToken)).body),
    ).map((session) => session.id);
    expect(remaining).not.toContain(id.sessionAliceMain);
    expect(remaining).not.toContain(id.sessionAliceBtw);
    expect(remaining).not.toContain(id.sessionAliceOlder);
    expect(remaining).toContain(id.sessionNoMarkdown);
    expect((await api("GET", sessionPath(id.sessionBob), bobToken)).status).toBe(200);
    expect((await remove(id.sessionAliceMain, aliceToken)).status).toBe(404);
  });

  it("rejects markdown reads of another member's session", async () => {
    const { bobToken } = currentFixture();
    const markdown = await api(
      "POST",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}/export`,
      bobToken,
      { format: "markdown" },
    );
    expect(markdown.status).toBe(404);
    expect(markdown.body).toMatchObject({ detail: "Session not found" });
  });

  it("replays sessions from JSONL with owner-only access and path-safe ids", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const replay = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`,
      aliceToken,
    );
    expect(replay.status).toBe(200);
    const body = asRecord(replay.body);
    expect(body.availability).toBe("available");
    const exchanges = asArray(body.exchanges).map(asRecord);
    expect(exchanges).toHaveLength(2);
    expect(exchanges.map((exchange) => exchange.exchange_id)).not.toContain(EX_STALE);
    expect(body.session).toMatchObject({
      id: id.sessionAliceMain,
      query: "How should study circles use source material?",
      user_id: id.alice,
      origin: {
        kind: "document",
        doc_path: "wiki/alpha-practice.md",
        passage: {
          quote: "alpha-anchor",
          context: "Alpha paragraph",
          section: null,
          occurrence: 1,
        },
      },
    });
    const sources = asArray(exchanges[0]?.sources).map(asRecord);
    expect(sources.map((source) => source.type)).toEqual([
      "article",
      "raw",
      "search",
      "query",
      "links",
    ]);
    expect(sources[2]).toMatchObject({
      label: "Search: pedagogy",
      type: "search",
      thinking: null,
      scope: null,
    });
    const threads = asArray(body.threads).map(asRecord);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.session).toMatchObject({
      id: id.sessionAliceBtw,
      origin: { kind: "answer", exchange_id: EX_1, passage: { quote: "concrete passage" } },
      origin_title: "How should study circles use source material?",
    });
    expect(asArray(threads[0]?.exchanges)).toHaveLength(2);

    for (const [token, sessionId, status] of [
      [bobToken, id.sessionAliceMain, 404],
      [aliceToken, id.sessionBob, 404],
      [malloryToken, id.sessionAliceMain, 403],
      [aliceToken, "00000000-0000-4000-8000-00000000b0ff", 404],
      [aliceToken, encodeURIComponent("s-2\\.."), 422],
      [aliceToken, "s-2", 422],
      [undefined, id.sessionAliceMain, 401],
    ] as const) {
      const denied = await api("GET", `/vaults/${id.vaultAlpha}/sessions/${sessionId}`, token);
      expect(denied.status).toBe(status);
      expect(denied.body).not.toHaveProperty("exchanges");
    }
  });

  it("projects admission, versioned progress and canonical finalizing content without leaking context or repairing rows", async () => {
    const before = await readFile(historyFile(id.sessionAliceMain), "utf8");
    const { input, accepted, admission } = await acceptReadReply(false);
    const observe = async (activity: string, expected: Record<string, unknown>) => {
      const response = await api(
        "GET",
        sessionPath(accepted.session_id),
        currentFixture().aliceToken,
      );
      expect(response.status).toBe(200);
      const body = Schema.decodeUnknownSync(SessionResponse)(response.body);
      expect(body.activity).toEqual({ reply_id: accepted.reply_id, status: activity });
      expect(body.exchanges).toContainEqual(
        expect.objectContaining({ reply_id: accepted.reply_id, ...expected }),
      );
      expect(response.text).not.toMatch(/context_messages|system_prompt_hash|Stale DB answer/u);
    };
    await observe("admitting", {
      exchange_id: input.exchange_id,
      query: input.question,
      status: "running",
      answer: "",
    });
    expect(await readFile(historyFile(id.sessionAliceMain), "utf8")).toBe(before);
    await runDb(admission.admit(accepted.reply_id));
    await updateReadReply(accepted.reply_id, {
      answer: "Committed partial",
      sources: completion().sources,
      version: 7,
    });
    await observe("running", {
      answer: "Committed partial",
      status: "running",
      version: 7,
      sources: completion().sources,
    });
    const settlement = await runDb(ReplySettlement);
    await runDb(
      settlement.begin(accepted.reply_id, { ...completion(), answer: "Recorded final answer" }),
    );
    await observe("settling", { answer: "Committed partial", status: "running" });
    const db = await runDb(testDb);
    const histories = await runDb(HistoryStore);
    const row = () =>
      runDb(
        db.account.query((d) => d.select().from(replies).where(eq(replies.id, accepted.reply_id))),
      );
    const [frozen] = await row();
    await runDb(
      histories.commit({ user_id: id.alice, session_id: accepted.session_id }, [
        Schema.decodeUnknownSync(HistorySettlementWrite)(frozen.settlement),
      ]),
    );
    await updateReadReply(accepted.reply_id, {
      status: "running",
      settlement: null,
      answer: "Stale DB answer",
      stopRequested: true,
    });
    const stale = await row();
    await observe("settling", {
      answer: "Recorded final answer",
      status: "completed",
      error: null,
    });
    expect(await row()).toEqual(stale);
  });

  it.each(["missing", "terminal"] as const)(
    "reports %s operation state behind unsettled history without repairing it",
    async (condition) => {
      const { accepted } = await acceptReadReply();
      await runDb(
        Effect.gen(function* () {
          const db = yield* testDb;
          if (condition === "missing")
            yield* db.account.write((d) =>
              d.delete(replies).where(eq(replies.id, accepted.reply_id)),
            );
          else
            yield* db.account.write((d) =>
              d
                .update(replies)
                .set({ status: "completed", answer: "Not in history" })
                .where(eq(replies.id, accepted.reply_id)),
            );
        }),
      );
      const response = await api(
        "GET",
        `/vaults/${id.vaultAlpha}/sessions/${accepted.session_id}`,
        currentFixture().aliceToken,
      );
      expect(response.status).toBe(503);
      expect(response.text).not.toContain("Not in history");
      expect(asRecord(response.body)).not.toHaveProperty("events");
    },
  );

  it.each(["document", "answer"] as const)(
    "retains unreadable %s notes instead of offering an empty replacement",
    async (origin) => {
      const sessionId = origin === "document" ? id.sessionAliceMain : id.sessionAliceBtw;
      await rm(historyFile(sessionId));
      const path =
        origin === "document"
          ? `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=wiki%2Falpha-practice.md`
          : sessionPath();
      const response = await api("GET", path, currentFixture().aliceToken);
      expect(response.status).toBe(200);
      if (origin === "answer")
        expect(response.text).toContain("Record the passage, the claim, and unresolved questions.");
      const notes = asArray(
        origin === "document" ? response.body : asRecord(response.body).threads,
      ).map(asRecord);
      const note = notes.find((detail) => asRecord(detail.session).id === sessionId);
      expect(note).toMatchObject({ availability: "unavailable", session: { id: sessionId } });
      expect(note).not.toHaveProperty("events");
    },
  );

  it.each(["", "/export", "/by-origin"])(
    "rechecks vault access after history I/O for %s reads",
    async (suffix) => {
      const db = await runDb(testDb);
      afterHistoryRead = () => {
        afterHistoryRead = undefined;
        return db
          .vault(id.vaultAlpha)
          .write((d) =>
            d
              .update(vaults)
              .set({ deletedAt: sql`now()` })
              .where(eq(vaults.id, id.vaultAlpha)),
          )
          .pipe(Effect.asVoid);
      };
      const path =
        suffix === "/by-origin"
          ? `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent("wiki/alpha-practice.md")}`
          : `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}${suffix}`;
      const response =
        suffix === "/export"
          ? await api("POST", path, currentFixture().aliceToken, { format: "markdown" })
          : await api("GET", path, currentFixture().aliceToken);
      expect(response.status).toBe(403);
      expect(response.text).not.toContain("Record the passage");
    },
  );

  it("rechecks parent ownership after loading child history", async () => {
    const db = await runDb(testDb);
    afterHistoryRead = (address) => {
      if (address.session_id !== id.sessionAliceBtw) return Effect.void;
      afterHistoryRead = undefined;
      return db.account
        .write((d) =>
          d.update(sessions).set({ userId: id.bob }).where(eq(sessions.id, id.sessionAliceMain)),
        )
        .pipe(Effect.asVoid);
    };
    const response = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`,
      currentFixture().aliceToken,
    );
    expect(response.status).toBe(404);
    expect(response.text).not.toContain("Record the passage");
  });

  it("refuses an older history read once settlement advanced the receipt and succeeds on refresh", async () => {
    const { accepted } = await acceptReadReply();
    const settlement = await runDb(ReplySettlement);
    afterHistoryRead = (address) => {
      if (address.session_id !== accepted.session_id) return Effect.void;
      afterHistoryRead = undefined;
      return Effect.gen(function* () {
        yield* settlement.begin(accepted.reply_id, completion());
        yield* settlement.publish(accepted.reply_id);
      }).pipe(Effect.orDie);
    };
    const path = `/vaults/${id.vaultAlpha}/sessions/${accepted.session_id}`;
    expect((await api("GET", path, currentFixture().aliceToken)).status).toBe(503);
    const refreshed = await api("GET", path, currentFixture().aliceToken);
    expect(refreshed.status).toBe(200);
    expect(asRecord(refreshed.body).activity).toBeNull();
    expect(asArray(asRecord(refreshed.body).exchanges)).toContainEqual(
      expect.objectContaining({
        reply_id: accepted.reply_id,
        status: "completed",
        answer: completion().answer,
      }),
    );
  });

  it("fails closed on malformed history instead of returning a salvaged prefix", async () => {
    const { aliceToken } = currentFixture();
    const replay = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionMalformed}`,
      aliceToken,
    );
    expect(replay.status).toBe(503);
    expect(replay.body).toMatchObject({
      detail: "Conversation history is unavailable; no content has been discarded",
    });

    await writeVaultFile(id.vaultAlpha, "sessions/00000000-0000-4000-8000-00000000b00a.jsonl", "");
    const emptyReplay = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/00000000-0000-4000-8000-00000000b00a`,
      aliceToken,
    );
    expect(emptyReplay.status).toBe(404);
    expect(emptyReplay.body).toMatchObject({ detail: "Session not found" });

    const crossVault = await api(
      "GET",
      `/vaults/${id.vaultBeta}/sessions/${id.sessionAliceMain}`,
      currentFixture().bobToken,
    );
    expect(crossVault.status).toBe(404);
    expect(crossVault.body).toMatchObject({ detail: "Session not found" });
  });

  it("derives Markdown from history, ignoring edited or missing sidecars", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const markdownOf = (session: string, token?: string) =>
      rawApi("POST", `/vaults/${id.vaultAlpha}/sessions/${session}/export`, token, {
        format: "markdown",
      });
    const response = await markdownOf(id.sessionAliceMain, aliceToken);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/markdown");
    const markdown = await response.text();
    expect(markdown).toContain("# How should study circles use source material?");
    expect(markdown).toContain("Record the passage, the claim, and unresolved questions.");
    expect(markdown).not.toContain("This came from the sidecar.");

    const missingSidecar = await markdownOf(id.sessionNoMarkdown, aliceToken);
    expect(missingSidecar.status).toBe(200);
    expect(await missingSidecar.text()).toContain("Derived without a sidecar.");

    expect((await markdownOf(id.sessionAliceMain, malloryToken)).status).toBe(403);
    expect((await markdownOf(id.sessionAliceMain)).status).toBe(401);
  });

  it("prepares one private export with attached notes and refuses unauthorized, unreadable, or active input", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const path = `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`;
    const response = await rawApi("POST", `${path}/export`, aliceToken, {
      format: "pdf",
      paper: "us-letter",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(response.headers.get("content-disposition")).toMatch(
      /^attachment; filename="[a-z0-9-]+\.pdf"$/u,
    );
    expect(await response.text()).toBe("%PDF-controlled-renderer");
    const exported = await rawApi("POST", `${path}/export`, aliceToken, { format: "markdown" });
    expect(exported.headers.get("content-disposition")).toMatch(
      /^attachment; filename="[a-z0-9-]+\.md"$/u,
    );
    const markdown = await exported.text();
    expect(markdown).toContain("It gives the group something specific to test.");
    expect(markdown).toContain("Keep claims proportional to the evidence.");
    expect(markdown).not.toContain("Raw source grounds the discussion.");
    const waiting = {
      started: Effect.runSync(Deferred.make<void>()),
      interrupted: Effect.runSync(Deferred.make<void>()),
    };
    pdfWait = waiting;
    const abort = new AbortController();
    const cancelled = expect(
      rawApi("POST", `${path}/export`, aliceToken, { format: "pdf" }, abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await Effect.runPromise(Deferred.await(waiting.started));
    abort.abort();
    await cancelled;
    await Effect.runPromise(Deferred.await(waiting.interrupted));
    pdfWait = null;
    for (const [token, status] of [
      [undefined, 401],
      [bobToken, 404],
      [malloryToken, 403],
    ] as const) {
      expect((await api("POST", `${path}/export`, token, { format: "pdf" })).status).toBe(status);
    }
    for (const invalid of [{ format: "pdf", paper: "unknown" }, { format: "docx" }, {}])
      expect((await api("POST", `${path}/export`, aliceToken, invalid)).status).toBe(422);
    const child = historyFile(id.sessionAliceBtw);
    const saved = await readFile(child);
    await writeFile(child, "{invalid}\n");
    expect((await api("POST", `${path}/export`, aliceToken, { format: "pdf" })).status).toBe(503);
    await writeFile(child, saved);
    await acceptReadReply();
    expect((await api("POST", `${path}/export`, aliceToken, { format: "pdf" })).status).toBe(409);
    expect(pdfRenders).toBe(2);
  });

  it("exports independent messages identically in PDF and Markdown without widening access", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const path = `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`;
    const saved = await rawApi("GET", path, aliceToken);
    const session = Schema.decodeUnknownSync(SessionResponse)(await saved.json());
    const root = session.exchanges[0]!;
    const note = session.threads.find((thread) => thread.availability === "available")!;
    if (note.availability !== "available") throw new Error("Expected an available note");
    const reply = note.exchanges[0]!;
    const messages = [
      { session_id: note.session.id, exchange_id: reply.exchange_id, role: "assistant" },
      { session_id: session.session.id, exchange_id: root.exchange_id, role: "user" },
    ];
    const response = await rawApi("POST", `${path}/export`, aliceToken, {
      format: "pdf",
      messages,
    });
    expect(response.status).toBe(200);
    const exported = await rawApi("POST", `${path}/export`, aliceToken, {
      format: "markdown",
      messages,
    });
    expect(exported.status).toBe(200);
    expect(exported.headers.get("cache-control")).toBe("private, no-store");
    const markdown = await exported.text();
    expect(markdown).toContain(root.query);
    expect(markdown).toContain(reply.answer);
    expect(markdown).not.toContain(root.answer);
    expect(markdown).not.toContain(reply.query);
    for (const [token, status] of [
      [undefined, 401],
      [bobToken, 404],
      [malloryToken, 403],
    ] as const)
      expect(
        (await api("POST", `${path}/export`, token, { format: "markdown", messages })).status,
      ).toBe(status);
    for (const format of ["pdf", "markdown"]) {
      expect(
        (await api("POST", `${path}/export`, aliceToken, { format, messages: [] })).status,
      ).toBe(422);
      expect(
        (
          await api("POST", `${path}/export`, aliceToken, {
            format,
            messages: [{ ...messages[0], exchange_id: id.vaultBeta }],
          })
        ).status,
      ).toBe(409);
    }
    expect(pdfRenders).toBe(1);
  });

  it("keeps MCP reads and exports aligned with HTTP and key scope", async () => {
    const { aliceToken } = currentFixture();
    const created = await api("POST", "/auth/api-keys", aliceToken, {
      label: "export reader",
      vault_ids: [id.vaultAlpha],
      can_ask: false,
      can_change: false,
    });
    expect(created.status).toBe(201);
    const key = String(asRecord(created.body).raw_key);
    const mcp = await openMcp(currentState().started.url, key);
    for (const [name, route, args] of [
      ["list_sessions", "sessions", { limit: 1, offset: 1 }],
      ["list_jobs", "jobs", { limit: 1, offset: 0, status: "completed" }],
      ["read_job", `jobs/${id.runAlpha}`, { job_id: id.runAlpha }],
      ["list_articles", "wiki", { limit: 1, offset: 1, sort: "linked", run: id.runAlpha }],
      ["read_document", "doc", { path: "wiki/alpha-practice.md" }],
      ["read_chunks", "chunks", { path: "raw/books/capital.md", start: 0, end: 3 }],
      ["read_links", "links", { path: "wiki/alpha-practice.md" }],
    ] as const) {
      const query = new URLSearchParams(Object.entries(args).map(([k, v]) => [k, String(v)]));
      const http = await api("GET", `/vaults/${id.vaultAlpha}/${route}?${query}`, key);
      expect(http.status).toBe(200);
      const result = asRecord((await mcp.call(name, { vault_id: id.vaultAlpha, ...args })).result);
      expect(result.structuredContent).toEqual(
        name === "read_chunks" ? { chunks: http.body } : http.body,
      );
      expect(
        asRecord((await mcp.call(name, { ...args, vault_id: id.vaultBeta })).result).isError,
      ).toBe(true);
    }
    const params = { vault_id: id.vaultAlpha, session_id: id.sessionAliceMain };
    const call = (args: Record<string, unknown> = {}) =>
      mcp.call("read_session", { ...params, ...args });
    const content = (message: Record<string, unknown>) =>
      asRecord(asRecord(asRecord(message.result).structuredContent).data);
    const path = sessionPath();
    const saved = content(await call());
    expect(saved).toEqual((await api("GET", path, aliceToken)).body);
    expect(content(await call({ format: "json" }))).toEqual(saved);
    const session = Schema.decodeUnknownSync(SessionResponse)(saved);
    const root = session.exchanges[0]!;
    const note = session.threads.find((thread) => thread.availability === "available")!;
    if (note.availability !== "available") throw new Error("Expected an available note");
    const reply = note.exchanges[0]!;
    const messages = [
      { session_id: note.session.id, exchange_id: reply.exchange_id, role: "assistant" },
      { session_id: session.session.id, exchange_id: root.exchange_id, role: "user" },
    ];
    const exported = async (body: object) =>
      (await rawApi("POST", `${path}/export`, aliceToken, body)).text();
    expect(content(await call({ format: "markdown" })).markdown).toBe(
      await exported({ format: "markdown" }),
    );
    const selected = content(await call({ format: "markdown", messages }));
    expect(selected.markdown).toBe(await exported({ format: "markdown", messages }));
    expect(selected.filename).toMatch(/^[a-z0-9-]+\.md$/u);
    expect(pdfRenders).toBe(0);
    const prepared = content(await call({ format: "pdf", messages, paper: "us-letter" }));
    expect(prepared.filename).toMatch(/^[a-z0-9-]+\.pdf$/u);
    expect(Buffer.from(String(prepared.pdf), "base64").toString()).toBe("%PDF-controlled-renderer");
    expect(Object.keys(content(await call({ format: "pdf" }))).sort()).toEqual(["filename", "pdf"]);
    for (const format of ["json", "markdown", "pdf"]) {
      expect(asRecord((await call({ format, session_id: id.sessionBob })).result).isError).toBe(
        true,
      );
      expect(asRecord((await call({ format, vault_id: id.vaultBeta })).result).isError).toBe(true);
    }
    for (const format of ["markdown", "pdf"]) {
      expect((await call({ format, messages: [] })).error).toMatchObject({ code: -32602 });
      expect(
        (await call({ format, messages: [{ ...messages[0], role: "unknown" }] })).error,
      ).toMatchObject({ code: -32602 });
      expect(
        asRecord(
          (await call({ format, messages: [{ ...messages[0], exchange_id: id.vaultBeta }] }))
            .result,
        ).isError,
      ).toBe(true);
    }
    for (const invalid of [
      { messages },
      { format: "json", messages },
      { format: "invalid" },
      { format: "pdf", paper: "invalid" },
    ])
      expect((await call(invalid)).error).toMatchObject({ code: -32602 });
    await writeFile(historyFile(id.sessionAliceBtw), "{invalid}\n");
    for (const format of ["markdown", "pdf"])
      expect(asRecord((await call({ format })).result).isError).toBe(true);
    expect(pdfRenders).toBe(2);
  });

  it("pages every source exactly once when a bulk import gives sources tied timestamps", async () => {
    const { aliceToken } = currentFixture();
    const sources = Array.from({ length: 137 }, (_, index) => ({
      id: uuid(`11111111-0000-4000-8000-${index.toString(16).padStart(12, "0")}`),
      vaultId: id.vaultAlpha,
      filePath: `raw/docs/page-${index}.md`,
      fileHash: `file-${index}`,
      bodyHash: `body-${index}`,
      sourceType: "document",
      updatedAt: new Date(index < 80 ? "2026-07-09T12:00:00Z" : "2026-07-08T12:00:00Z"),
    }));
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vaultAlpha).write((d) => d.delete(sourceDocuments));
        yield* db.vault(id.vaultAlpha).transaction((tx) => seedSources(tx, [...sources].reverse()));
      }),
    );
    for (const limit of [50, 37]) {
      const ids: unknown[] = [];
      for (let offset = 0; offset < sources.length; offset += limit) {
        const response = await api(
          "GET",
          `/vaults/${id.vaultAlpha}/raw/sources?limit=${limit}&offset=${offset}`,
          aliceToken,
        );
        expect(response.status).toBe(200);
        const page = asPage(response.body);
        expect(page.pagination).toEqual({ limit, offset, total: sources.length });
        ids.push(...itemRecords(page).map((source) => source.id));
      }
      expect(ids).toEqual(sources.map((source) => source.id));
    }
  });

  it("queries sources by metadata, the vault's own fields and dates at their written precision", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    await writeVaultFile(
      id.vaultAlpha,
      "config.yaml",
      "metadata:\n  tradition:\n    type: string\n    description: school of thought\n",
    );
    const query = (body: Record<string, unknown>, token = aliceToken) =>
      api("POST", `/vaults/${id.vaultAlpha}/raw/sources/query`, token, body);
    const paths = (response: ApiResponse) =>
      itemRecords(asPage(response.body)).map((source) => source.file_path);

    const all = await query({});
    expect(all.status).toBe(200);
    expect(asPage(all.body).pagination).toEqual({ limit: 50, offset: 0, total: 4 });
    expect(paths(all)[0]).toBe("raw/books/capital.md");

    expect(paths(await query({ author: "lenin" }))).toEqual(["raw/articles/organization.md"]);
    expect(paths(await query({ tags: ["Economics"] }))).toEqual(["raw/books/capital.md"]);
    expect(paths(await query({ genre: "ESSAY" }))).toEqual(["raw/articles/organization.md"]);
    expect(paths(await query({ date_from: "1867-05", date_to: "1867-05-01" }))).toEqual([
      "raw/books/capital.md",
    ]);
    expect(paths(await query({ date_to: "1866-12" }))).toEqual([]);
    expect(paths(await query({ fields: { tradition: "Marxist" } }))).toEqual([
      "raw/books/capital.md",
    ]);

    const unknown = await query({ fields: { region: "europe" } });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      detail: 'Unknown metadata field "region": this vault\'s fields are tradition.',
    });
    expect((await query({ date_from: "1860s" })).status).toBe(422);

    const titled = await query({ sort: "title", limit: 2, offset: 1 });
    expect(asPage(titled.body).pagination).toEqual({ limit: 2, offset: 1, total: 4 });
    expect(paths(titled)).toEqual(["raw/books/encoded title.md", "raw/articles/organization.md"]);

    expect((await query({}, malloryToken)).status).toBe(403);
  });

  it("lists raw sources with search, source-type filter, nullability, and authz", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const sources = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 4 });
    expect(sources.map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
      "raw/articles/organization.md",
      "raw/speeches/mass-strike.md",
      "raw/books/encoded title.md",
    ]);
    const speech = sources.find((source) => source.file_path === "raw/speeches/mass-strike.md");
    expect(speech).toMatchObject({
      title: null,
      url: null,
      origin: null,
      genre: null,
      tags: [],
      derived_extras: {},
    });

    const searched = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?search=Marx`,
      aliceToken,
    );
    expect(searched.status).toBe(200);
    expect(itemRecords(asPage(searched.body)).map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
    ]);
    expect(asPage(searched.body).pagination.total).toBe(1);

    const emptyParams = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?search=&source_type=`,
      aliceToken,
    );
    expect(emptyParams.status).toBe(200);
    expect(asPage(emptyParams.body).pagination.total).toBe(4);

    const filtered = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?source_type=article`,
      aliceToken,
    );
    expect(filtered.status).toBe(200);
    expect(itemRecords(asPage(filtered.body)).map((source) => source.source_type)).toEqual([
      "article",
    ]);
    expect(asPage(filtered.body).pagination.total).toBe(1);

    const byTag = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?tag=party`, aliceToken);
    expect(byTag.status).toBe(200);
    expect(itemRecords(asPage(byTag.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(byTag.body).pagination.total).toBe(1);

    const byTagCase = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=ECONOMICS`,
      aliceToken,
    );
    expect(byTagCase.status).toBe(200);
    expect(itemRecords(asPage(byTagCase.body)).map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
    ]);
    expect(asPage(byTagCase.body).pagination.total).toBe(1);

    const tagComposed = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&source_type=article`,
      aliceToken,
    );
    expect(tagComposed.status).toBe(200);
    expect(itemRecords(asPage(tagComposed.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(tagComposed.body).pagination.total).toBe(1);

    const tagComposedMiss = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&source_type=book`,
      aliceToken,
    );
    expect(tagComposedMiss.status).toBe(200);
    expect(asPage(tagComposedMiss.body).items).toEqual([]);
    expect(asPage(tagComposedMiss.body).pagination.total).toBe(0);

    const tagSearched = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&search=Lenin`,
      aliceToken,
    );
    expect(tagSearched.status).toBe(200);
    expect(itemRecords(asPage(tagSearched.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(tagSearched.body).pagination.total).toBe(1);

    const tagNoMatch = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=absent`,
      aliceToken,
    );
    expect(tagNoMatch.status).toBe(200);
    expect(asPage(tagNoMatch.body).items).toEqual([]);
    expect(asPage(tagNoMatch.body).pagination.total).toBe(0);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 4 },
    });

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const paths = async (params: string) =>
      itemRecords(
        asPage(
          (await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?${params}`, aliceToken)).body,
        ),
      ).map((source) => source.file_path);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vaultAlpha).write((d) =>
          d
            .update(sourceDocuments)
            .set({ title: "Imperialism 100% Revised", tags: ["Imperialism"] })
            .where(eq(sourceDocuments.id, id.sourceBook)),
        );
        yield* db
          .vault(id.vaultAlpha)
          .write((d) => d.delete(sourceDocuments).where(eq(sourceDocuments.id, id.sourceArticle)));
      }),
    );
    expect(await paths("search=capital")).toEqual([]);
    expect(await paths("search=100%25 rev")).toEqual(["raw/books/capital.md"]);
    expect(await paths("search=1_0")).toEqual([]);
    expect(await paths("tag=economics")).toEqual([]);
    expect(await paths("tag=IMPERIALISM")).toEqual(["raw/books/capital.md"]);
    expect(await paths("search=lenin")).toEqual([]);
    expect(await paths("tag=party")).toEqual([]);
    const indexed = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vaultAlpha)
          .query((d) =>
            d.all<{ readonly text: number; readonly tags: number }>(
              sql`select (select count(*) from source_text where source_text match '"lenin"') as text, (select count(*) from source_tags where tag = 'party') as tags`,
            ),
          );
      }),
    );
    expect(indexed).toEqual([{ text: 0, tags: 0 }]);
    expect(await paths("search=ma")).toEqual(["raw/books/capital.md"]);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`);
    expect(unauthenticated.status).toBe(401);
  });
});
