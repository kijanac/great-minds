import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type RequestListener,
  type Server as NodeServer,
} from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  authCodes,
  ideas,
  llmCostEvents,
  pipelineRuns,
  searchIndex,
  sessions,
  sourceIncarnations,
  sourceProposals,
  topicMembership,
  topics,
  type TransactionClient,
  userDocuments,
  users,
  vaultMemberships,
  vaults,
  AccountDatabase,
  VaultFiles,
  type DatabaseHandle,
} from "@great-minds/database";
import { testDb, type TestDb } from "./test-db.ts";
import {
  CreateReplyRequest,
  Email,
  SessionId,
  type SessionOrigin,
  Uuid,
} from "@great-minds/domain";
import { and, eq, sql } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { makeAppLayer } from "../../src/app-layer.ts";
import {
  seedConversationReply,
  type ConversationSeedServices,
} from "../../scripts/lib/seed-conversation.ts";
import { ClockService, makeTestClock } from "../../src/platform/clock.ts";
import { AppConfig, type AppConfigShape } from "../../src/platform/config.ts";
import { FileIngestBatches } from "../../src/sources/file-ingest-batches.ts";
import { StructuredLogger, StructuredLoggerLive } from "../../src/platform/logging.ts";
import { makeTestMailer } from "../../src/platform/mailer.ts";
import { ProposalsService } from "../../src/sources/proposals.ts";
import { makeTestRandomBytes } from "../../src/platform/random.ts";
import { startServer } from "../../src/server.ts";
import { SessionsService } from "../../src/conversations/sessions.ts";
import { SourceDocumentsService } from "../../src/sources/source-documents.ts";
import { WebSessionService } from "../../src/accounts/web-sessions.ts";
import { authHeaders, issueSession } from "./web-session.ts";
import { UrlIngestService } from "../../src/sources/url-ingest.ts";
import { VaultDeletion } from "../../src/deletion.ts";
import { replyHistoryTestDatabaseUrl, resetWorkflowQueue } from "./reply-history-database.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";
import { seedSources } from "./source-documents.ts";

export const initialTime = new Date("2026-07-10T12:00:00.000Z");
export const decodeUuid = Schema.decodeUnknownSync(Uuid);
export const decodeSessionId = Schema.decodeUnknownSync(SessionId);

export const id = {
  alice: decodeUuid("00000000-0000-4000-8000-000000010001"),
  bob: decodeUuid("00000000-0000-4000-8000-000000010002"),
  carol: decodeUuid("00000000-0000-4000-8000-000000010003"),
  mallory: decodeUuid("00000000-0000-4000-8000-000000010004"),
  vault: decodeUuid("00000000-0000-4000-8000-000000010101"),
  source: decodeUuid("00000000-0000-4000-8000-000000010501"),
  conflictingProposal: decodeUuid("00000000-0000-4000-8000-000000010601"),
  topic: decodeUuid("00000000-0000-4000-8000-000000010301"),
  ideaOne: decodeUuid("00000000-0000-4000-8000-000000010701"),
  ideaTwo: decodeUuid("00000000-0000-4000-8000-000000010702"),
  run: decodeUuid("00000000-0000-4000-8000-000000010801"),
  cache: decodeUuid("00000000-0000-4000-8000-000000011001"),
  cost: decodeUuid("00000000-0000-4000-8000-000000011101"),
  session: decodeSessionId("00000000-0000-4000-8000-000000011201"),
  sessionShare: decodeUuid("00000000-0000-4000-8000-000000011301"),
  referenceShare: decodeUuid("00000000-0000-4000-8000-000000011302"),
  deleteUploadRun: decodeUuid("00000000-0000-4000-8000-000000011501"),
  deleteUrlRun: decodeUuid("00000000-0000-4000-8000-000000011502"),
  reference: decodeUuid("00000000-0000-4000-8000-000000011401"),
  m32SourceA: decodeUuid("00000000-0000-4000-8000-000000013001"),
  m32SourceB: decodeUuid("00000000-0000-4000-8000-000000013002"),
  m32StagedRun: decodeUuid("00000000-0000-4000-8000-000000013101"),
  m32StagedRunOther: decodeUuid("00000000-0000-4000-8000-000000013108"),
  m32UrlRun: decodeUuid("00000000-0000-4000-8000-000000013102"),
  m32UrlFailRun: decodeUuid("00000000-0000-4000-8000-000000013103"),
  m32UrlPdfRun: decodeUuid("00000000-0000-4000-8000-000000013104"),
  m32UrlCollisionA: decodeUuid("00000000-0000-4000-8000-000000013105"),
  m32UrlCollisionB: decodeUuid("00000000-0000-4000-8000-000000013106"),
  m32UrlReplayRun: decodeUuid("00000000-0000-4000-8000-000000013107"),
  m32UrlRetryRun: decodeUuid("00000000-0000-4000-8000-000000013108"),
  m32UrlReconcileRun: decodeUuid("00000000-0000-4000-8000-000000013109"),
  m32UrlSlowRun: decodeUuid("00000000-0000-4000-8000-000000013110"),
} as const;

export type TestServices =
  | ConversationSeedServices
  | AppConfig
  | AccountDatabase
  | VaultFiles
  | ClockService
  | FileIngestBatches
  | ProposalsService
  | SessionsService
  | SourceDocumentsService
  | StructuredLogger
  | WebSessionService
  | UrlIngestService
  | VaultDeletion;

export type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly random: ReturnType<typeof makeTestRandomBytes>;
  readonly mailer: ReturnType<typeof makeTestMailer>;
  readonly storageRoot: string;
};

export type Fixture = {
  readonly aliceToken: string;
  readonly bobToken: string;
  readonly carolToken: string;
  readonly malloryToken: string;
};

export type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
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
  allowPrivateUrlFetch: true,
  serverHost: "127.0.0.1",
  serverPort: 0,
});

export const buildTestState = async () => {
  const clock = makeTestClock(initialTime);
  const random = makeTestRandomBytes();
  const mailer = makeTestMailer();
  const storageRoot = await mkdtemp(join(tmpdir(), "great-minds-write-storage-"));
  const configLayer = Layer.succeed(AppConfig, testConfig(databaseUrl(), storageRoot));
  const appLayer = makeAppLayer({
    workflowEngine: TestWorkflowEngineLive,
    config: configLayer,
    clock: clock.layer,
    mailer: mailer.layer,
    logger: StructuredLoggerLive,
    randomBytes: random.layer,
  });
  const started = await startServer({ layer: appLayer, host: "127.0.0.1", port: 0 });
  return { started, clock, random, mailer, storageRoot } satisfies TestState;
};

export const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

export const EX_PROMOTE = decodeUuid("00000000-0000-4000-8000-000000000401");
export const EX_PROPOSAL = decodeUuid("00000000-0000-4000-8000-000000000402");
export const EX_EMPTY = decodeUuid("00000000-0000-4000-8000-000000000403");
export const EX_MISSING = decodeUuid("00000000-0000-4000-8000-000000000404");
export const EX_ANY = decodeUuid("00000000-0000-4000-8000-000000000405");

export const createSessionForTest = (
  userId: Uuid,
  idempotencyKey: string,
  exchange: {
    readonly id: Uuid;
    readonly query: string;
    readonly answer: string;
  },
  origin?: SessionOrigin,
) =>
  runDb(
    Effect.gen(function* () {
      const response = yield* seedConversationReply(
        userId,
        id.vault,
        Schema.decodeUnknownSync(CreateReplyRequest)({
          reply_id: randomUUID(),
          exchange_id: exchange.id,
          question: exchange.query,
          session: {
            kind: "new",
            idempotency_key: idempotencyKey,
            ...(origin === undefined ? {} : { origin }),
          },
        }),
        { answer: exchange.answer },
      );
      return response.session_id;
    }),
  );

export const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(llmCostEvents)).pipe(Effect.orDie);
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

export const readVaultFile = (vaultId: string, path: string) =>
  readFile(join(currentState().storageRoot, "vaults", vaultId, path), "utf8");

export const readUserFile = (userId: string, path: string) =>
  readFile(join(currentState().storageRoot, "users", userId, path), "utf8");

export const fileExists = async (path: string) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

export const vaultFileExists = (vaultId: string, path: string) =>
  fileExists(join(currentState().storageRoot, "vaults", vaultId, path));

export const userFileExists = (userId: string, path: string) =>
  fileExists(join(currentState().storageRoot, "users", userId, path));

export const proposalFileExists = (proposalId: string) =>
  fileExists(join(currentState().storageRoot, "proposals", `${proposalId}.md`));

export const proposalRow = (proposalId: Uuid) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      const rows = yield* db
        .vault(id.vault)
        .query((d) => d.select().from(sourceProposals).where(eq(sourceProposals.id, proposalId)));
      const row = rows[0];
      if (row === undefined) throw new Error(`proposal ${proposalId} not found`);
      return row;
    }),
  );

export const acceptDecisionWithoutFinishing = (proposalId: Uuid, status: "APPROVED" | "REJECTED") =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.vault(id.vault).write((d) =>
        d
          .update(sourceProposals)
          .set({ status, reviewedAt: sql`now()` })
          .where(and(eq(sourceProposals.id, proposalId), eq(sourceProposals.status, "PENDING"))),
      );
    }),
  );

export const reconcileReviews = () =>
  runDb(Effect.flatMap(ProposalsService, (proposals) => proposals.reconcileReviewsOnce()));

export const holdUncommitted = async (
  file: (db: TestDb) => DatabaseHandle,
  change: (tx: TransactionClient) => Effect.Effect<unknown, unknown>,
) => {
  const runtime = currentState().started.runtime;
  const applied = await runtime.runPromise(Deferred.make<void>());
  const release = await runtime.runPromise(Deferred.make<void>());
  const holder = runtime.runFork(
    Effect.flatMap(testDb, (db) =>
      file(db).transaction((tx) =>
        Effect.gen(function* () {
          yield* change(tx).pipe(Effect.orDie);
          yield* Deferred.succeed(applied, undefined);
          yield* Deferred.await(release);
        }),
      ),
    ),
  );
  await runtime.runPromise(Deferred.await(applied));
  return async () => {
    await runtime.runPromise(Deferred.succeed(release, undefined));
    await runtime.runPromise(Fiber.join(holder));
  };
};

export const vaultOwnerId = (vaultId: Uuid) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      const rows = yield* db
        .vault(vaultId)
        .query((d) =>
          d.select({ ownerId: vaults.ownerId }).from(vaults).where(eq(vaults.id, vaultId)),
        );
      return rows[0]?.ownerId;
    }),
  );

export const issueToken = (userId: Uuid) => runDb(issueSession(userId));

export const deletedLifetimes = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      return yield* db.vault(id.vault).query((d) =>
        d
          .select()
          .from(sourceIncarnations)
          .where(
            and(
              eq(sourceIncarnations.sourceId, id.source),
              sql`${sourceIncarnations.deletedAt} IS NOT NULL`,
            ),
          ),
      );
    }),
  );

export const seedBase = async (): Promise<Fixture> => {
  await runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account
        .write((d) =>
          d.insert(users).values([
            {
              id: id.alice,
              email: Email.make("alice@example.com"),
              createdAt: initialTime,
              sponsored: true,
            },
            {
              id: id.bob,
              email: Email.make("bob@example.com"),
              createdAt: initialTime,
              sponsored: true,
            },
            {
              id: id.carol,
              email: Email.make("carol@example.com"),
              createdAt: initialTime,
              sponsored: true,
            },
            {
              id: id.mallory,
              email: Email.make("mallory@example.com"),
              createdAt: initialTime,
              sponsored: true,
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db.vault(id.vault).transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.insert(vaults).values({
            id: id.vault,
            name: "Alpha Vault",
            ownerId: id.alice,
            createdAt: initialTime,
          });
          yield* tx.insert(vaultMemberships).values([
            {
              id: decodeUuid("00000000-0000-4000-8000-000000012001"),
              userId: id.alice,
              role: "EDITOR",
            },
            {
              id: decodeUuid("00000000-0000-4000-8000-000000012002"),
              userId: id.bob,
              role: "EDITOR",
            },
            {
              id: decodeUuid("00000000-0000-4000-8000-000000012003"),
              userId: id.carol,
              role: "VIEWER",
            },
          ]);
        }),
      );
    }),
  );
  return {
    aliceToken: await issueToken(id.alice),
    bobToken: await issueToken(id.bob),
    carolToken: await issueToken(id.carol),
    malloryToken: await issueToken(id.mallory),
  };
};

export const seedSourceGraph = async () => {
  await writeVaultFile(
    id.vault,
    "raw/books/capital.md",
    `---\nsource_id: ${id.source}\nsource_incarnation: ${id.source}\nsource_type: book\ntitle: Capital\n---\nCapital body.\n`,
  );
  await runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db
        .vault(id.vault)
        .transaction((tx) =>
          seedSources(tx, {
            id: id.source,
            filePath: "raw/books/capital.md",
            fileHash: "file-hash",
            bodyHash: "body-hash",
            sourceType: "book",
            title: "Capital",
            tags: [],
            derivedExtras: {},
          }),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(topics).values({
            topicId: id.topic,
            slug: "capital",
            title: "Capital",
            description: "Capital",
          }),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(ideas).values([
            {
              ideaId: id.ideaOne,
              documentId: id.source,
              kind: "concept",
              label: "value",
              description: "Value",
            },
            {
              ideaId: id.ideaTwo,
              documentId: id.source,
              kind: "concept",
              label: "labor",
              description: "Labor",
            },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(topicMembership).values([
            { topicId: id.topic, ideaId: id.ideaOne },
            { topicId: id.topic, ideaId: id.ideaTwo },
          ]),
        )
        .pipe(Effect.orDie);
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(searchIndex).values({
            path: "raw/books/capital.md",
            chunkIndex: 0,
            heading: "Capital",
            body: "Capital body",
            contentHash: "chunk-hash",
          }),
        )
        .pipe(Effect.orDie);
    }),
  );
};

export const api = async (
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
): Promise<ApiResponse> => {
  return apiAt(currentState().started.url, method, `/v1${path}`, bearer, body);
};

export const apiAt = async (
  baseUrl: string,
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
): Promise<ApiResponse> => {
  const headers = new Headers();
  if (bearer !== undefined) {
    for (const [name, value] of Object.entries(authHeaders(bearer))) headers.set(name, value);
  }
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? undefined : (JSON.parse(text) as unknown),
    text,
  };
};

export const uploadApi = async (
  path: string,
  bearer: string | undefined,
  form: FormData,
): Promise<ApiResponse> => {
  const headers = new Headers();
  if (bearer !== undefined) {
    for (const [name, value] of Object.entries(authHeaders(bearer))) headers.set(name, value);
  }
  const response = await fetch(`${currentState().started.url}/v1${path}`, {
    method: "POST",
    headers,
    body: form,
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? undefined : (JSON.parse(text) as unknown),
    text,
  };
};

export const uploadEndlessBody = (path: string, bearer: string, timeoutMs = 10_000) =>
  new Promise<number>((resolve, reject) => {
    const boundary = "gm-endless-upload";
    const request = httpRequest(`${currentState().started.url}/v1${path}`, {
      method: "POST",
      headers: {
        ...authHeaders(bearer),
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
    });
    const guard = setTimeout(() => {
      request.destroy();
      reject(new Error(`no response within ${timeoutMs}ms while the body was still streaming`));
    }, timeoutMs);
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    const pump = () => {
      let accepting = true;
      while (accepting && !request.destroyed) {
        accepting = request.write(chunk);
      }
    };
    request.on("response", (response) => {
      response.resume();
      response.on("end", () => {
        clearTimeout(guard);
        request.destroy();
        resolve(response.statusCode ?? 0);
      });
    });
    request.on("error", (error) => {
      clearTimeout(guard);
      reject(error);
    });
    request.on("drain", pump);
    request.write(
      `--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="endless.bin"\r\ncontent-type: application/octet-stream\r\n\r\n`,
    );
    pump();
  });

export const withLocalHttpServer = async <A>(
  handler: RequestListener,
  use: (baseUrl: string) => Promise<A>,
) => {
  const server: NodeServer = createServer(handler);
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("local HTTP test server did not bind to a TCP port");
    }
    return await use(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error === undefined ? resolve() : reject(error)));
    });
  }
};

export const sourceIngested = (row: typeof pipelineRuns.$inferSelect) =>
  row.stages
    .find((stage) => stage.phase === "source_ingest")
    ?.steps.every((step) => step.status === "completed") === true;

export const waitForPipelineRun = async (
  runId: Uuid,
  predicate: (row: typeof pipelineRuns.$inferSelect) => boolean,
  timeoutMs: number = 10_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, runId)))
          .pipe(Effect.orDie);
      }),
    );
    const row = rows[0];
    if (row !== undefined && predicate(row)) return row;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for pipeline run ${runId}`);
};

export const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

export const asArray = (value: unknown): Array<Record<string, unknown>> => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value.map(asRecord);
};

export const costRows = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      return yield* db.account
        .query((d) =>
          d
            .select({
              userId: llmCostEvents.userId,
              vaultId: llmCostEvents.vaultId,
              costUsd: llmCostEvents.costUsd,
            })
            .from(llmCostEvents)
            .orderBy(llmCostEvents.costUsd),
        )
        .pipe(Effect.orDie);
    }),
  );

export const countTable = <A>(table: A) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      const file = table === sessions || table === userDocuments ? db.account : db.vault(id.vault);
      const rows = yield* file
        .query((d) => d.select({ total: sql<number>`count(*)` }).from(table as never))
        .pipe(Effect.orDie);
      return rows[0]?.total ?? 0;
    }),
  );

export const waitFor = async <A>(
  load: () => Promise<A>,
  ready: (value: A) => boolean,
  timeoutMs = 10_000,
) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await load();
    if (ready(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`condition was not met within ${timeoutMs}ms`);
};

export const useWriteEndpoints = () => {
  beforeAll(async () => {
    await resetWorkflowQueue();
    state = await buildTestState();
  });

  beforeEach(async () => {
    const current = currentState();
    current.clock.set(initialTime);
    current.random.reset();
    current.mailer.sent.length = 0;
    await resetDatabase();
    await resetStorage();
    fixture = await seedBase();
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

export const reSeedBase = async () => {
  fixture = await seedBase();
};
