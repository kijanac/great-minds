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
  topicRelated,
  topics,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
} from "@great-minds/database";
import { testDb } from "./test-db.ts";
import { onlyVault } from "./test-db.ts";
import { Email, SessionId, Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Deferred, Effect, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { makeAppLayer, type AppLayerServices } from "../../src/app-layer.ts";
import { makeReplyAdmission } from "../../src/conversations/history/admission.ts";
import {
  HistoryStore,
  type HistoryStoreShape,
  type HistoryAddress,
} from "../../src/conversations/history/store.ts";
import { RandomBytesService } from "../../src/platform/random.ts";
import { PdfRenderer } from "../../src/conversations/publication/pdf.ts";
import { VaultAccessService } from "../../src/vaults/vault-access.ts";
import { command } from "./reply-admission.ts";
import { ConversationTurnFixture, savedConversation } from "./saved-conversation.ts";
import { ClockService, makeTestClock } from "../../src/platform/clock.ts";
import { AppConfig, type AppConfigShape } from "../../src/platform/config.ts";
import { sha256Hex } from "../../src/platform/crypto.ts";
import { StructuredLoggerLive } from "../../src/platform/logging.ts";
import { makeTestMailer } from "../../src/platform/mailer.ts";
import { startServer } from "../../src/server.ts";
import { authHeaders, issueSession } from "./web-session.ts";
import { replyHistoryTestDatabaseUrl, resetWorkflowQueue } from "./reply-history-database.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";
import { seedSources, type SeededSource } from "./source-documents.ts";

export const initialTime = new Date("2026-07-09T12:00:00.000Z");
export const uuid = Schema.decodeUnknownSync(Uuid);
export const sessionId = Schema.decodeUnknownSync(SessionId);

export const id = {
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

export const EX_STALE = "00000000-0000-4000-8000-000000000801";
export const EX_1 = "00000000-0000-4000-8000-000000000802";
export const EX_1_BTW_1 = "00000000-0000-4000-8000-000000000803";
export const EX_1_BTW_2 = "00000000-0000-4000-8000-000000000804";
export const EX_2 = "00000000-0000-4000-8000-000000000805";
export const EX_GOOD = "00000000-0000-4000-8000-000000000806";
export const EX_ORIGIN_A = "00000000-0000-4000-8000-000000000809";
export const EX_ORIGIN_P = "00000000-0000-4000-8000-00000000080a";

export const aliceApiKey = "gm_alice_read_key";

export type TestServices = AppLayerServices;

export const probe: {
  afterHistoryRead: ((address: HistoryAddress) => Effect.Effect<void>) | undefined;
  pdfRenders: number;
  pdfWait: { started: Deferred.Deferred<void>; interrupted: Deferred.Deferred<void> } | null;
} = { afterHistoryRead: undefined, pdfRenders: 0, pdfWait: null };
export const decorateReadHistories = (histories: HistoryStoreShape): HistoryStoreShape => ({
  ...histories,
  read: (address, receipt) =>
    Effect.gen(function* () {
      const file = yield* histories.read(address, receipt);
      if (probe.afterHistoryRead !== undefined) yield* probe.afterHistoryRead(address);
      return file;
    }),
});

export type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly storageRoot: string;
};

export type Fixture = {
  readonly aliceToken: string;
  readonly bobToken: string;
  readonly malloryToken: string;
  readonly aliceApiKey: string;
};

export type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
};

export type PageBody = {
  readonly items: readonly unknown[];
  readonly pagination: {
    readonly limit: number;
    readonly offset: number;
    readonly total: number;
  };
};

let state: TestState | undefined;
let fixture: Fixture | undefined;

export const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

export const currentFixture = () => {
  if (fixture === undefined) {
    throw new Error("fixture is not initialized");
  }
  return fixture;
};

export const databaseUrl = () => replyHistoryTestDatabaseUrl;

export const testConfig = (url: string, dataDir: string): AppConfigShape => ({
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

export const buildTestState = async () => {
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
          probe.pdfRenders += 1;
          const waiting = probe.pdfWait;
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

export const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

export const acceptReadReply = (confirm = true) =>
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

export const sessionPath = (sessionId = id.sessionAliceMain) =>
  `/vaults/${id.vaultAlpha}/sessions/${sessionId}`;
export const historyFile = (sessionId: SessionId) =>
  join(currentState().storageRoot, "users", id.alice, "conversations", `${sessionId}.jsonl`);
export const updateReadReply = (replyId: Uuid, values: Partial<typeof replies.$inferInsert>) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.update(replies).set(values).where(eq(replies.id, replyId)));
    }),
  );

export const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.reset;
    }),
  );

export const resetStorage = async () => {
  const root = currentState().storageRoot;
  for (const entry of await readdir(root)) {
    if (entry !== ".conversation-history.lock")
      await rm(join(root, entry), { recursive: true, force: true });
  }
};

export const writeVaultFile = async (vaultId: string, path: string, content: string) => {
  const fullPath = join(currentState().storageRoot, "vaults", vaultId, path);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
};

export const writeSessionFixture = (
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

export const replyNode = (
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

export const issueToken = (userId: Uuid) => runDb(issueSession(userId));

export const seedFixtures = async (): Promise<Fixture> => {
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

export const rawApi = async (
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

export const api = async (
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

export const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

export const asPage = (value: unknown): PageBody => {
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

export const itemRecords = (page: PageBody) => page.items.map(asRecord);

export const asArray = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value;
};

export const useReadEndpoints = () => {
  beforeAll(async () => {
    await resetWorkflowQueue();
    state = await buildTestState();
  });

  beforeEach(async () => {
    probe.afterHistoryRead = undefined;
    probe.pdfRenders = 0;
    probe.pdfWait = null;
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
};
