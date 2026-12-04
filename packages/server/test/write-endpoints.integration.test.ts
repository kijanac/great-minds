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
  compileCacheEntries,
  compileIntents,
  fileIngestBatches,
  fileIngestFiles,
  ideas,
  llmCostEvents,
  pipelineRuns,
  searchIndex,
  sessions,
  shares,
  sourceIncarnations,
  sourceDocuments,
  sourceProposals,
  topicMembership,
  topics,
  type TransactionClient,
  urlIngestRequests,
  userDocuments,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
  AccountDatabase,
  VaultFiles,
  type DatabaseHandle,
} from "@great-minds/database";
import { testDb, type TestDb } from "./fixtures/test-db.ts";
import {
  CreateReplyRequest,
  Email,
  SessionId,
  type SessionOrigin,
  Uuid,
} from "@great-minds/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { makeAppLayer } from "../src/app-layer.ts";
import {
  seedConversationReply,
  type ConversationSeedServices,
} from "../scripts/lib/seed-conversation.ts";
import { ClockService, makeTestClock } from "../src/clock.ts";
import { AppConfig, type AppConfigShape } from "../src/config.ts";
import { CostLedger, CostLedgerLive } from "../src/cost-ledger.ts";
import { bodyContentHash, fileContentHash, rawFileHash } from "../src/crypto.ts";
import { FileIngestBatches } from "../src/file-ingest-batches.ts";
import { StructuredLogger, StructuredLoggerLive } from "../src/logging.ts";
import { makeTestMailer } from "../src/mailer.ts";
import { parseFrontmatter } from "../src/markdown.ts";
import { ProposalsService } from "../src/proposals.ts";
import { makeTestRandomBytes } from "../src/random.ts";
import { startServer } from "../src/server.ts";
import { SessionsService } from "../src/sessions.ts";
import { admitSource, SourceDocumentsService } from "../src/source-documents.ts";
import { encodeSourceControl, sourceIdForKey } from "../src/source-identity.ts";
import { WebSessionService } from "../src/web-sessions.ts";
import { authHeaders, issueSession, mcpKey } from "./fixtures/web-session.ts";
import { UrlIngestService } from "../src/url-ingest.ts";
import { VaultDeletion } from "../src/vault-deletion.ts";
import { ConversationTurnFixture, savedConversation } from "./fixtures/saved-conversation.ts";
import {
  replyHistoryTestDatabaseUrl,
  resetWorkflowQueue,
} from "./fixtures/reply-history-database.ts";
import { TestWorkflowEngineLive } from "./fixtures/workflow-engine.ts";
import { seedSources } from "./fixtures/source-documents.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { pdfDocument } from "./fixtures/pdf.ts";

const initialTime = new Date("2026-07-10T12:00:00.000Z");
const decodeUuid = Schema.decodeUnknownSync(Uuid);
const decodeSessionId = Schema.decodeUnknownSync(SessionId);

const id = {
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

type TestServices =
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

type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly random: ReturnType<typeof makeTestRandomBytes>;
  readonly mailer: ReturnType<typeof makeTestMailer>;
  readonly storageRoot: string;
};

type Fixture = {
  readonly aliceToken: string;
  readonly bobToken: string;
  readonly carolToken: string;
  readonly malloryToken: string;
};

type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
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
  allowPrivateUrlFetch: true,
  serverHost: "127.0.0.1",
  serverPort: 0,
});

const buildTestState = async () => {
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

const runDb = <A>(effect: Effect.Effect<A, unknown, TestServices>) =>
  currentState().started.runtime.runPromise(effect);

const EX_PROMOTE = decodeUuid("00000000-0000-4000-8000-000000000401");
const EX_PROPOSAL = decodeUuid("00000000-0000-4000-8000-000000000402");
const EX_EMPTY = decodeUuid("00000000-0000-4000-8000-000000000403");
const EX_MISSING = decodeUuid("00000000-0000-4000-8000-000000000404");
const EX_ANY = decodeUuid("00000000-0000-4000-8000-000000000405");

const createSessionForTest = (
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

const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(llmCostEvents)).pipe(Effect.orDie);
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

const readVaultFile = (vaultId: string, path: string) =>
  readFile(join(currentState().storageRoot, "vaults", vaultId, path), "utf8");

const readUserFile = (userId: string, path: string) =>
  readFile(join(currentState().storageRoot, "users", userId, path), "utf8");

const fileExists = async (path: string) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const vaultFileExists = (vaultId: string, path: string) =>
  fileExists(join(currentState().storageRoot, "vaults", vaultId, path));

const userFileExists = (userId: string, path: string) =>
  fileExists(join(currentState().storageRoot, "users", userId, path));

const proposalFileExists = (proposalId: string) =>
  fileExists(join(currentState().storageRoot, "proposals", `${proposalId}.md`));

const proposalRow = (proposalId: Uuid) =>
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

const acceptDecisionWithoutFinishing = (proposalId: Uuid, status: "APPROVED" | "REJECTED") =>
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

const reconcileReviews = () =>
  runDb(Effect.flatMap(ProposalsService, (proposals) => proposals.reconcileReviewsOnce()));

const holdUncommitted = async (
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

const vaultOwnerId = (vaultId: Uuid) =>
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

const issueToken = (userId: Uuid) => runDb(issueSession(userId));

const deletedLifetimes = () =>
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

const seedBase = async (): Promise<Fixture> => {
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
              vaultId: id.vault,
              userId: id.alice,
              role: "EDITOR",
            },
            {
              id: decodeUuid("00000000-0000-4000-8000-000000012002"),
              vaultId: id.vault,
              userId: id.bob,
              role: "EDITOR",
            },
            {
              id: decodeUuid("00000000-0000-4000-8000-000000012003"),
              vaultId: id.vault,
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

const seedSourceGraph = async () => {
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
            vaultId: id.vault,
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
            vaultId: id.vault,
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
              vaultId: id.vault,
              documentId: id.source,
              kind: "concept",
              label: "value",
              description: "Value",
            },
            {
              ideaId: id.ideaTwo,
              vaultId: id.vault,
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
            vaultId: id.vault,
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

const api = async (
  method: string,
  path: string,
  bearer?: string,
  body?: unknown,
): Promise<ApiResponse> => {
  return apiAt(currentState().started.url, method, `/v1${path}`, bearer, body);
};

const apiAt = async (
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

const uploadApi = async (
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

const uploadEndlessBody = (path: string, bearer: string, timeoutMs = 10_000) =>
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

const withLocalHttpServer = async <A>(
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

const waitForPipelineRun = async (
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

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

const asArray = (value: unknown): Array<Record<string, unknown>> => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value.map(asRecord);
};

const costRows = () =>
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

const countTable = <A>(table: A) =>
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

const waitFor = async <A>(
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

describe("M3.1 write endpoint integration", () => {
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

  it("creates vaults, seeds config conditionally, and updates config only for owners", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", "/vaults", aliceToken, {
      name: "New Project",
      thematic_hint: "Prefer movement debates.",
      kinds: ["movement", "debate"],
    });
    expect(created.status).toBe(201);
    const createdBody = asRecord(created.body);
    const createdVaultId = String(createdBody.id);
    expect(createdBody).toMatchObject({
      name: "New Project",
      owner_id: id.alice,
    });
    expect(await readVaultFile(createdVaultId, "config.yaml")).toContain(
      "Prefer movement debates.",
    );

    await writeVaultFile(
      id.vault,
      "config.yaml",
      "thematic_hint: Old\nkinds:\n  - person\nweb_search: true\nmetadata:\n  tradition:\n    type: string\n",
    );
    const updated = await api("PATCH", `/vaults/${id.vault}/config`, aliceToken, {
      thematic_hint: "New steer",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      thematic_hint: "New steer",
      kinds: ["person"],
    });
    const configText = await readVaultFile(id.vault, "config.yaml");
    expect(configText).toContain("web_search: true");
    expect(configText).toContain("metadata:");

    const denied = await api("PATCH", `/vaults/${id.vault}/config`, bobToken, {
      thematic_hint: "Editor steer",
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ detail: "Only vault owners can perform this action" });
  });

  it("renames a vault only for its current owner without changing its content or identity", async () => {
    const { aliceToken, bobToken, carolToken, malloryToken } = currentFixture();
    const config = "thematic_hint: Original focus\nkinds: [person]\n";
    await writeVaultFile(id.vault, "config.yaml", config);
    const path = `/vaults/${id.vault}`;
    expect((await api("PATCH", path, aliceToken, { name: "  " })).status).toBe(422);
    for (const token of [bobToken, carolToken, malloryToken]) {
      expect((await api("PATCH", path, token, { name: "Denied" })).status).toBe(403);
    }
    expect((await api("PATCH", path, aliceToken, { name: "  Research Library  " })).status).toBe(
      204,
    );
    expect((await api("GET", path, aliceToken)).body).toMatchObject({
      id: id.vault,
      name: "Research Library",
      owner_id: id.alice,
      member_count: 3,
    });
    expect((await api("GET", "/vaults", aliceToken)).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: id.vault, name: "Research Library" }),
      ]),
    });
    expect(await readVaultFile(id.vault, "config.yaml")).toBe(config);
    expect(
      (await api("POST", `${path}/transfer-ownership`, aliceToken, { new_owner_user_id: id.bob }))
        .status,
    ).toBe(204);
    expect((await api("PATCH", path, aliceToken, { name: "Former owner" })).status).toBe(403);
    expect((await api("PATCH", path, bobToken, { name: "New owner’s library" })).status).toBe(204);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.update(vaults).set({ deletedAt: initialTime }).where(eq(vaults.id, id.vault)),
          );
      }),
    );
    expect((await api("PATCH", path, bobToken, { name: "Deleted vault" })).status).toBe(403);
  });

  it("manages members with owner guards, invite role limits, 404s, and ownership transfer", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const invalidInvite = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "new@example.com",
      role: "owner",
    });
    expect(invalidInvite.status).toBe(422);

    const invited = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "New@Example.com",
      role: "viewer",
    });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({ email: "new@example.com", role: "viewer" });
    expect(currentState().mailer.sent).toHaveLength(1);
    expect(currentState().mailer.sent[0]?.body).toContain(
      "Sign in at http://localhost:5173 to access it.",
    );

    const existingInvite = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "bob@example.com",
      role: "viewer",
    });
    expect(existingInvite.status).toBe(201);
    expect(existingInvite.body).toMatchObject({ email: "bob@example.com", role: "viewer" });
    const bobMemberships = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ role: vaultMemberships.role })
              .from(vaultMemberships)
              .where(
                and(eq(vaultMemberships.vaultId, id.vault), eq(vaultMemberships.userId, id.bob)),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(bobMemberships).toEqual([{ role: "EDITOR" }]);

    const editorDenied = await api("POST", `/vaults/${id.vault}/members`, bobToken, {
      email: "other@example.com",
      role: "editor",
    });
    expect(editorDenied.status).toBe(403);

    const missingUser = await api(
      "PUT",
      `/vaults/${id.vault}/members/00000000-0000-4000-8000-000000019999`,
      aliceToken,
      { role: "viewer" },
    );
    expect(missingUser.status).toBe(404);
    expect(missingUser.body).toMatchObject({ detail: "User not found" });

    const nonMember = await api("PUT", `/vaults/${id.vault}/members/${id.mallory}`, aliceToken, {
      role: "viewer",
    });
    expect(nonMember.status).toBe(404);
    expect(nonMember.body).toMatchObject({ detail: "User is not a member of this vault" });

    const promotedToOwner = await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, {
      role: "owner",
    });
    expect(promotedToOwner.status).toBe(422);
    const ownerDemoted = await api("PUT", `/vaults/${id.vault}/members/${id.alice}`, aliceToken, {
      role: "editor",
    });
    expect(ownerDemoted.status).toBe(400);
    const ownerRemoved = await api("DELETE", `/vaults/${id.vault}/members/${id.alice}`, aliceToken);
    expect(ownerRemoved.status).toBe(400);

    const changed = await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, {
      role: "viewer",
    });
    expect(changed.status).toBe(200);
    expect(asRecord(changed.body).role).toBe("viewer");

    const removed = await api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, aliceToken);
    expect(removed.status).toBe(204);
    const removedAgain = await api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, aliceToken);
    expect(removedAgain.status).toBe(404);

    await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, { role: "editor" });
    const selfTransfer = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.alice,
    });
    expect(selfTransfer.status).toBe(400);

    const transferred = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    expect(transferred.status).toBe(204);
    const members = await api("GET", `/vaults/${id.vault}/members`, bobToken);
    expect(members.status).toBe(200);
    expect(members.body).toMatchObject({
      items: [
        { user_id: id.bob, role: "owner" },
        { user_id: id.alice, role: "editor" },
        { email: "new@example.com", role: "viewer" },
      ],
    });
    expect((await api("GET", `/vaults/${id.vault}/members?limit=1`, bobToken)).body).toMatchObject({
      items: [{ user_id: id.bob, role: "owner" }],
    });
  });

  it("serializes concurrent ownership transfers so a former owner cannot transfer again", async () => {
    const { aliceToken } = currentFixture();
    const transfers = [id.bob, id.carol].map((newOwner) =>
      api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
        new_owner_user_id: newOwner,
      }),
    );

    const responses = await Promise.all(transfers);
    expect(responses.map((response) => response.status).sort()).toEqual([204, 403]);
    const ownership = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const vaultRows = yield* db
          .vault(id.vault)
          .query((d) =>
            d.select({ ownerId: vaults.ownerId }).from(vaults).where(eq(vaults.id, id.vault)),
          )
          .pipe(Effect.orDie);
        const previousOwnerRows = yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ role: vaultMemberships.role })
              .from(vaultMemberships)
              .where(
                and(eq(vaultMemberships.vaultId, id.vault), eq(vaultMemberships.userId, id.alice)),
              ),
          )
          .pipe(Effect.orDie);
        return {
          ownerId: vaultRows[0]?.ownerId,
          previousOwnerRole: previousOwnerRows[0]?.role,
        };
      }),
    );
    expect([id.bob, id.carol]).toContain(ownership.ownerId);
    expect(ownership.previousOwnerRole).toBe("EDITOR");
  });

  it("refuses a transfer to an account whose deletion committed first", async () => {
    const { aliceToken } = currentFixture();
    const commitDeletion = await holdUncommitted(
      (db) => db.account,
      (tx) =>
        tx
          .update(users)
          .set({ deletedAt: sql`now()` })
          .where(eq(users.id, id.bob)),
    );
    const transfer = api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    await commitDeletion();
    const response = await transfer;
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ detail: "That account is being deleted" });
    expect(await vaultOwnerId(id.vault)).toBe(id.alice);
  });

  it("refuses vault access and transfer once vault deletion committed, then finishes cleanup", async () => {
    const { aliceToken, bobToken } = currentFixture();
    await writeVaultFile(id.vault, "raw/docs/kept.md", "# Kept until cleanup\n");
    const commitDeletion = await holdUncommitted(
      (db) => db.vault(id.vault),
      (tx) =>
        tx
          .update(vaults)
          .set({ deletedAt: sql`now()` })
          .where(eq(vaults.id, id.vault)),
    );
    const transfer = api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    await commitDeletion();
    const response = await transfer;
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ detail: "This vault is being deleted" });
    const members = await api("GET", `/vaults/${id.vault}/members`, aliceToken);
    expect(members.body).toMatchObject({ detail: "This vault is being deleted" });
    const bobVaults = await api("GET", "/vaults", bobToken);
    expect(bobVaults.body).toMatchObject({ items: [], pagination: { total: 0 } });
    expect(await vaultFileExists(id.vault, "raw/docs/kept.md")).toBe(true);

    const reconciled = await runDb(
      Effect.flatMap(VaultDeletion, (service) => service.reconcileOnce()),
    );
    expect(reconciled).toBe(1);
    expect(await vaultOwnerId(id.vault)).toBeUndefined();
    expect(await vaultFileExists(id.vault, "raw/docs/kept.md")).toBe(false);
  });

  it("keeps a vault transferred away before its previous owner deletes their account", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const transferred = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    expect(transferred.status).toBe(204);
    const deleted = await api("DELETE", "/auth/me", aliceToken, { confirm: "DELETE" });
    expect(deleted.status).toBe(204);

    expect(await vaultOwnerId(id.vault)).toBe(id.bob);
    const detail = await api("GET", `/vaults/${id.vault}`, bobToken);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ role: "owner", member_count: 2 });
  });

  it("returns 403 to non-members on new vault write endpoints", async () => {
    const { malloryToken } = currentFixture();
    await seedSourceGraph();

    const responses = await Promise.all([
      api("PATCH", `/vaults/${id.vault}/config`, malloryToken, { thematic_hint: "Denied" }),
      api("POST", `/vaults/${id.vault}/members`, malloryToken, {
        email: "blocked@example.com",
        role: "editor",
      }),
      api("PUT", `/vaults/${id.vault}/members/${id.bob}`, malloryToken, { role: "viewer" }),
      api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, malloryToken),
      api("POST", `/vaults/${id.vault}/transfer-ownership`, malloryToken, {
        new_owner_user_id: id.bob,
      }),
      api("DELETE", `/vaults/${id.vault}`, malloryToken),
      api("POST", `/vaults/${id.vault}/proposals`, malloryToken, {
        content: "blocked",
        content_type: "texts",
      }),
      api("GET", `/vaults/${id.vault}/proposals`, malloryToken),
      api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, malloryToken),
      api("POST", `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`, malloryToken),
    ]);

    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: responses.length }, () => 403),
    );
  });

  it("creates, lists, gets, approves, rejects, and guards source proposals", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();
    const viewerCreate = await api("POST", `/vaults/${id.vault}/proposals`, carolToken, {
      content: "viewer proposal",
      content_type: "texts",
    });
    expect(viewerCreate.status).toBe(403);

    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "A proposed source body.",
      content_type: "texts",
      title: "Proposed Source",
      author: "Editor",
    });
    expect(created.status).toBe(201);
    const proposal = asRecord(created.body);
    const proposalId = String(proposal.id);
    expect(proposal).toMatchObject({
      vault_id: id.vault,
      status: "pending",
      application: null,
      source_deleted: false,
      title: "Proposed Source",
      author: "Editor",
      content_type: "texts",
    });
    expect(await proposalFileExists(proposalId)).toBe(true);

    const listed = await api("GET", `/vaults/${id.vault}/proposals?status=pending`, carolToken);
    expect(listed.status).toBe(200);
    expect(asRecord(listed.body).pagination).toMatchObject({ total: 1 });

    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${proposalId}`, carolToken);
    expect(fetched.status).toBe(200);
    expect(asRecord(fetched.body).id).toBe(proposalId);

    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    expect(
      asRecord(
        (await ownerMcp.call("list_proposals", { vault_id: id.vault, status: "pending" })).result,
      ).structuredContent,
    ).toEqual(listed.body);
    expect(
      asRecord(
        (await ownerMcp.call("read_proposal", { vault_id: id.vault, proposal_id: proposalId }))
          .result,
      ).structuredContent,
    ).toEqual(fetched.body);
    const editorReview = await editorMcp.call("review_proposal", {
      vault_id: id.vault,
      proposal_id: proposalId,
      status: "approved",
    });
    expect(asRecord(editorReview.result).isError).toBe(true);

    const approved = await api("PATCH", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: "approved", application: "applied" });
    const destPath = String(asRecord(approved.body).dest_path);
    expect(await vaultFileExists(id.vault, destPath)).toBe(true);
    expect(await proposalFileExists(proposalId)).toBe(true);
    expect(await countTable(compileIntents)).toBe(1);
    expect(await countTable(sourceDocuments)).toBe(1);

    const secondCreate = await editorMcp.call("create_proposal", {
      vault_id: id.vault,
      content: "A second proposed source body.",
      content_type: "texts",
      title: "Second Proposed Source",
    });
    const secondProposalId = String(asRecord(asRecord(secondCreate.result).structuredContent).id);
    const secondApproved = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${secondProposalId}`,
      aliceToken,
      { status: "approved" },
    );
    expect(secondApproved.status).toBe(200);
    const pendingIntents = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({
                id: compileIntents.id,
                pipelineRunId: compileIntents.pipelineRunId,
                dispatchedAt: compileIntents.dispatchedAt,
              })
              .from(compileIntents)
              .where(
                and(eq(compileIntents.vaultId, id.vault), isNull(compileIntents.dispatchedAt)),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(pendingIntents).toHaveLength(1);
    expect(pendingIntents[0]?.pipelineRunId).toBeNull();

    const reviewedAgain = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${proposalId}`,
      aliceToken,
      { status: "rejected" },
    );
    expect(reviewedAgain.status).toBe(409);
    expect(reviewedAgain.body).toMatchObject({ detail: "Proposal already approved" });
    const retriedApproval = await ownerMcp.call("review_proposal", {
      vault_id: id.vault,
      proposal_id: proposalId,
      status: "approved",
    });
    expect(asRecord(retriedApproval.result).structuredContent).toMatchObject({
      status: "approved",
      application: "applied",
    });
    expect(await countTable(sourceDocuments)).toBe(2);

    const rejectCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Reject me.",
      content_type: "texts",
    });
    const rejectId = String(asRecord(rejectCreate.body).id);
    const rejected = await api("PATCH", `/vaults/${id.vault}/proposals/${rejectId}`, aliceToken, {
      status: "rejected",
    });
    expect(rejected.status).toBe(200);
    expect(await proposalFileExists(rejectId)).toBe(false);
  });

  it("accepts exactly one of two concurrent review decisions", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Contested proposal body.",
      content_type: "texts",
      title: "Contested Proposal",
    });
    expect(created.status).toBe(201);
    const proposalId = decodeUuid(String(asRecord(created.body).id));
    const proposalPath = `/vaults/${id.vault}/proposals/${proposalId}`;

    const reviews = await Promise.all([
      api("PATCH", proposalPath, aliceToken, { status: "approved" }),
      api("PATCH", proposalPath, aliceToken, { status: "rejected" }),
    ]);
    expect(reviews.map((review) => review.status).sort()).toEqual([200, 409]);
    const decision = asRecord(reviews.find((review) => review.status === 200)?.body).status;

    const row = await proposalRow(proposalId);
    expect(row.status).toBe(decision === "approved" ? "APPROVED" : "REJECTED");
    expect(row.reviewedAt).not.toBeNull();
    expect(row.completedAt).not.toBeNull();
    if (decision === "rejected") {
      expect(await proposalFileExists(proposalId)).toBe(false);
      expect(await countTable(sourceDocuments)).toBe(0);
      return;
    }
    expect(await readVaultFile(id.vault, row.destPath)).toContain("Contested proposal body.");
    expect(await proposalFileExists(proposalId)).toBe(true);
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
  });

  it("finishes accepted decisions whose requests died before completing them", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const approvedCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Orphaned approval body.",
      content_type: "texts",
    });
    const rejectedCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Orphaned rejection body.",
      content_type: "texts",
    });
    const approvedId = decodeUuid(String(asRecord(approvedCreate.body).id));
    const rejectedId = decodeUuid(String(asRecord(rejectedCreate.body).id));
    await acceptDecisionWithoutFinishing(approvedId, "APPROVED");
    await acceptDecisionWithoutFinishing(rejectedId, "REJECTED");

    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken);
    expect(fetched.body).toMatchObject({ status: "approved", application: "applying" });
    const flip = await api("PATCH", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken, {
      status: "rejected",
    });
    expect(flip.status).toBe(409);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await proposalFileExists(rejectedId)).toBe(true);

    expect(await reconcileReviews()).toBe(2);
    const approvedRow = await proposalRow(approvedId);
    expect(approvedRow.status).toBe("APPROVED");
    expect(approvedRow.completedAt).not.toBeNull();
    expect(await readVaultFile(id.vault, approvedRow.destPath)).toContain(
      "Orphaned approval body.",
    );
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
    expect(await proposalFileExists(approvedId)).toBe(true);
    const rejectedRow = await proposalRow(rejectedId);
    expect(rejectedRow.status).toBe("REJECTED");
    expect(rejectedRow.completedAt).not.toBeNull();
    expect(await proposalFileExists(rejectedId)).toBe(false);
    expect(await reconcileReviews()).toBe(0);

    const repeat = await api("PATCH", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken, {
      status: "approved",
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body).toMatchObject({ status: "approved", application: "applied" });
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
  });

  it("completes an accepted approval without publishing once its source lifetime has ended", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Retired lifetime body.",
      content_type: "texts",
    });
    const proposalId = decodeUuid(String(asRecord(created.body).id));
    await acceptDecisionWithoutFinishing(proposalId, "APPROVED");
    const accepted = await proposalRow(proposalId);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d
            .update(sourceIncarnations)
            .set({ deletedAt: sql`now()` })
            .where(eq(sourceIncarnations.id, accepted.sourceIncarnationId!)),
        );
      }),
    );

    expect(await reconcileReviews()).toBe(1);
    const row = await proposalRow(proposalId);
    expect(row.status).toBe("APPROVED");
    expect(row.completedAt).not.toBeNull();
    expect(row.outcome).toBe("SOURCE_ENDED");
    expect(await vaultFileExists(id.vault, row.destPath)).toBe(false);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken);
    expect(fetched.body).toMatchObject({
      status: "approved",
      application: "not_applied",
      source_deleted: true,
    });
  });

  it("offers only rejection for a pending proposal whose source was deleted after submission", async () => {
    const { aliceToken, bobToken } = currentFixture();
    await seedSourceGraph();
    const request = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(request.status).toBe(201);
    const proposalId = String(asRecord(request.body).id);
    const deleted = await api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, aliceToken);
    expect(deleted.status).toBe(204);

    const listed = await api("GET", `/vaults/${id.vault}/proposals?status=pending`, aliceToken);
    expect(listed.body).toMatchObject({
      items: [{ id: proposalId, status: "pending", source_deleted: true }],
    });
    const approval = await api("PATCH", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken, {
      status: "approved",
    });
    expect(approval.status).toBe(409);
    expect(approval.body).toMatchObject({
      detail:
        "The source this proposal targets was deleted after it was submitted, so it can only be rejected.",
    });
    const rejection = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${proposalId}`,
      aliceToken,
      {
        status: "rejected",
      },
    );
    expect(rejection.status).toBe(200);
    expect(rejection.body).toMatchObject({ status: "rejected", application: null });
  });

  it("deletes sources directly and through idempotent editor deletion requests", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();
    await seedSourceGraph();

    const viewerRequest = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      carolToken,
    );
    expect(viewerRequest.status).toBe(403);
    expect(viewerRequest.body).toMatchObject({ detail: "Viewers cannot request source deletion" });

    const ownerRequest = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      aliceToken,
    );
    expect(ownerRequest.status).toBe(400);

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(sourceProposals).values({
              id: id.conflictingProposal,
              sourceIncarnationId: sql`(SELECT incarnation_id FROM source_documents WHERE id = ${id.source})`,
              vaultId: id.vault,
              userId: id.bob,
              status: "PENDING",
              contentType: "user_suggestion",
              title: "Conflicting proposal",
              destPath: "raw/books/capital.md",
              sourceId: id.source,
            }),
          )
          .pipe(Effect.orDie);
      }),
    );
    const conflict = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      detail: "A pending proposal already targets this source",
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.delete(sourceProposals).where(eq(sourceProposals.id, id.conflictingProposal)),
          )
          .pipe(Effect.orDie);
      }),
    );

    const request = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(request.status).toBe(201);
    const deletionProposalId = String(asRecord(request.body).id);
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const duplicate = await editorMcp.call("request_source_deletion", {
      vault_id: id.vault,
      source_id: id.source,
    });
    expect(asRecord(asRecord(duplicate.result).structuredContent).id).toBe(deletionProposalId);

    const approved = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${deletionProposalId}`,
      aliceToken,
      { status: "approved" },
    );
    expect(approved.status).toBe(200);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).not.toContain("Capital body.");
    expect(await proposalFileExists(deletionProposalId)).toBe(false);
    expect(await countTable(compileIntents)).toBe(0);
    expect(await deletedLifetimes()).toHaveLength(1);

    await resetDatabase();
    await resetStorage();
    fixture = await seedBase();
    const { aliceToken: freshAliceToken } = currentFixture();
    await seedSourceGraph();
    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, freshAliceToken),
    );
    const read = await api("GET", `/vaults/${id.vault}/raw/sources/${id.source}`, freshAliceToken);
    expect(read.status).toBe(200);
    expect(
      asRecord(
        (await ownerMcp.call("read_source", { vault_id: id.vault, source_id: id.source })).result,
      ).structuredContent,
    ).toEqual(read.body);
    const deleted = await ownerMcp.call("delete_source", {
      vault_id: id.vault,
      source_id: id.source,
    });
    expect(asRecord(deleted.result).structuredContent).toEqual({ source_id: id.source });
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    const deletionRows = await deletedLifetimes();
    expect(deletionRows).toHaveLength(1);
    expect(deletionRows[0]).toMatchObject({ attemptCount: 1 });
    expect(deletionRows[0]?.completedAt).toBeInstanceOf(Date);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).toBe(
      encodeSourceControl({
        sourceId: id.source,
        incarnationId: deletionRows[0]!.id,
        state: "deleted",
      }),
    );

    const missing = await api(
      "DELETE",
      `/vaults/${id.vault}/raw/sources/${id.source}`,
      freshAliceToken,
    );
    expect(missing.status).toBe(404);
  });

  it("commits source deletion and retries idempotent storage cleanup from its outbox", async () => {
    const { aliceToken } = currentFixture();
    await seedSourceGraph();
    const sourcePath = join(currentState().storageRoot, "vaults", id.vault, "raw/books/capital.md");
    await rm(sourcePath);
    await mkdir(sourcePath);

    const deleted = await api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, aliceToken);
    expect(deleted.status).toBe(204);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);

    const pending = await deletedLifetimes();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ attemptCount: 1, completedAt: null });

    await rm(sourcePath, { recursive: true });
    const reconciled = await runDb(
      Effect.gen(function* () {
        const sourceDocumentsService = yield* SourceDocumentsService;
        return yield* sourceDocumentsService.reconcileDeletionsOnce();
      }),
    );
    expect(reconciled).toBe(1);

    const completed = await deletedLifetimes();
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ attemptCount: 2 });
    expect(completed[0]?.completedAt).toBeInstanceOf(Date);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).toBe(
      encodeSourceControl({
        sourceId: id.source,
        incarnationId: completed[0]!.id,
        state: "deleted",
      }),
    );
  });

  it("ingests raw markdown with owner guards, frontmatter, hashes, and compile intents", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const input = {
      content: "# Raw Title\n\nRaw body paragraph.",
      dest: "raw/docs/raw-direct.md",
      origin: "fixture",
    };
    const raw = await api("POST", `/vaults/${id.vault}/ingest`, aliceToken, input);
    expect(raw.status).toBe(201);
    const rawResult = asRecord(raw.body);
    const rawId = decodeUuid(rawResult.id);
    const rawPath = String(rawResult.file_path);
    expect(rawPath).toBe(`raw/docs/raw-direct-${rawId}.md`);
    const rawText = await readVaultFile(id.vault, rawPath);
    const incarnationId = decodeUuid(parseFrontmatter(rawText).frontmatter.source_incarnation);
    expect(rawText).toBe(
      `---\nsource_id: ${rawId}\nsource_type: document\norigin: fixture\nsource_incarnation: ${incarnationId}\n---\n# Raw Title\n\nRaw body paragraph. ^p0\n`,
    );

    const rawRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(sourceDocuments)
              .where(and(eq(sourceDocuments.vaultId, id.vault), eq(sourceDocuments.id, rawId))),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(rawRows).toHaveLength(1);
    expect(rawRows[0]).toMatchObject({
      id: rawId,
      filePath: rawPath,
      sourceType: "document",
      origin: "fixture",
      incarnationId,
      fileHash: fileContentHash(rawText),
      bodyHash: bodyContentHash("# Raw Title\n\nRaw body paragraph. ^p0\n"),
      clientHash: null,
    });
    const readById = await api("GET", `/vaults/${id.vault}/raw/sources/${rawId}`, aliceToken);
    expect(readById.status).toBe(200);
    expect(asRecord(asRecord(readById.body).article)).toMatchObject({
      id: rawId,
      file_path: rawPath,
    });
    expect(asRecord(readById.body).body).toBe("# Raw Title\n\nRaw body paragraph. ^p0\n");
    expect(await countTable(compileIntents)).toBe(1);

    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const added = asRecord(
      asRecord((await mcp.call("ingest_text", { vault_id: id.vault, ...input })).result)
        .structuredContent,
    );
    const addedRead = await api("GET", `/vaults/${id.vault}/raw/sources/${added.id}`, aliceToken);
    expect(addedRead.status).toBe(200);
    expect(asRecord(addedRead.body).body).toBe(asRecord(readById.body).body);

    const editorDenied = await api("POST", `/vaults/${id.vault}/ingest`, bobToken, {
      content: "Denied",
      dest: "raw/docs/denied.md",
    });
    expect(editorDenied.status).toBe(403);
  });

  it("stages local files through the shared durable ingest workflow", async () => {
    const { aliceToken, carolToken } = currentFixture();
    const encoder = new TextEncoder();
    const inputs = [
      {
        name: "report.md",
        type: "text/markdown",
        bytes: encoder.encode("# Alpha report\n\nAlpha upload body."),
      },
      {
        name: "report.txt",
        type: "text/plain",
        bytes: encoder.encode("# Beta report\n\nBeta upload body."),
      },
      {
        name: "html-upload.html",
        type: "text/html",
        bytes: encoder.encode(
          "<html><head><title>HTML Upload</title></head><body><main><h1>HTML Upload</h1><p>Converted upload paragraph.</p></main></body></html>",
        ),
      },
    ].map((input) => ({ ...input, hash: rawFileHash(input.bytes) }));
    const manifest = inputs.map((input) => ({
      name: input.name,
      size: input.bytes.byteLength,
      hash: input.hash,
      mimetype: input.type,
    }));

    const viewerPrepare = await api("POST", `/vaults/${id.vault}/file-ingests`, carolToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(viewerPrepare.status).toBe(403);

    const duplicateManifest = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [manifest[0], manifest[0]],
    });
    expect(duplicateManifest.status).toBe(400);
    expect(duplicateManifest.body).toMatchObject({
      detail: "duplicate file hashes are not allowed",
    });

    const prepared = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(prepared.status).toBe(201);
    expect(asRecord(prepared.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      created_by: id.alice,
      status: "uploading",
    });
    expect(asArray(asRecord(prepared.body).targets)).toEqual(
      manifest.map((file) => ({ hash: file.hash, transport: "api" })),
    );
    expect(asArray(asRecord(prepared.body).files).map((file) => asRecord(file).source_id)).toEqual(
      manifest.map((file) => sourceIdForKey(id.vault, `upload:${file.hash}`)),
    );

    const invalidHashForm = new FormData();
    invalidHashForm.append("file", new Blob(["invalid"]), "invalid.md");
    const invalidHash = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/not-a-hash`,
      aliceToken,
      invalidHashForm,
    );
    expect(invalidHash.status).toBe(422);

    const mismatchForm = new FormData();
    mismatchForm.append("file", new Blob(["wrong bytes"]), inputs[0]!.name);
    const mismatch = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${inputs[0]!.hash}`,
      aliceToken,
      mismatchForm,
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.body).toMatchObject({
      detail: "Uploaded file does not match its manifest",
    });

    for (const input of inputs) {
      const form = new FormData();
      form.append("file", new Blob([input.bytes], { type: input.type }), input.name);
      const uploaded = await uploadApi(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${input.hash}`,
        aliceToken,
        form,
      );
      expect(uploaded.status).toBe(204);
      expect(
        await fileExists(
          join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, input.hash),
        ),
      ).toBe(true);
    }

    const processed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/commit`,
      aliceToken,
    );
    expect(processed.status).toBe(200);
    expect(asRecord(processed.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      trigger: "staged_files",
      source_id: null,
    });

    const completed = await waitFor(
      () =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return (yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)),
              )
              .pipe(Effect.orDie))[0];
          }),
        ),
      (run) => run?.phaseStatus === "completed" || run?.status === "failed",
    );
    expect(completed).toMatchObject({
      currentPhase: "source_ingest",
      phaseStatus: "completed",
      status: "running",
    });

    const sourceIds = inputs.map((input) => sourceIdForKey(id.vault, `upload:${input.hash}`));
    expect(new Set(sourceIds).size).toBe(3);
    const sourcePaths = sourceIds.map((sourceId) => `raw/docs/${sourceId}.md`);
    expect(await readVaultFile(id.vault, sourcePaths[0]!)).toContain("Alpha upload body. ^p0");
    expect(await readVaultFile(id.vault, sourcePaths[1]!)).toContain("Beta upload body. ^p0");
    expect(await readVaultFile(id.vault, sourcePaths[2]!)).toContain(
      "# HTML Upload\n\nConverted upload paragraph. ^p0",
    );

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          sources: yield* db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ id: sourceDocuments.id, clientHash: sourceDocuments.clientHash })
                .from(sourceDocuments),
            )
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(compileIntents))
            .pipe(Effect.orDie),
          batches: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
          batchFiles: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(new Set(rows.sources.map((row) => row.id))).toEqual(new Set(sourceIds));
    expect(new Set(rows.sources.map((row) => row.clientHash))).toEqual(
      new Set(inputs.map((input) => input.hash)),
    );
    expect(rows.intents).toHaveLength(1);
    expect(rows.intents[0]?.pipelineRunId).toBe(id.m32StagedRun);
    expect(rows.batches).toHaveLength(1);
    expect(rows.batches[0]).toMatchObject({
      id: id.m32StagedRun,
      createdBy: id.alice,
      status: "completed",
    });
    expect(rows.batchFiles).toHaveLength(inputs.length);
    expect(new Set(rows.batchFiles.map((file) => file.status))).toEqual(new Set(["completed"]));
    const finished = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      aliceToken,
    );
    expect(asArray(asRecord(finished.body).files).map((file) => asRecord(file).source_id)).toEqual(
      sourceIds,
    );
    const opened = await api("GET", `/vaults/${id.vault}/raw/sources/${sourceIds[0]}`, aliceToken);
    expect(opened.status).toBe(200);
    expect(asRecord(opened.body).body).toContain("Alpha upload body.");

    for (const input of inputs) {
      expect(
        await fileExists(
          join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, input.hash),
        ),
      ).toBe(false);
    }

    const dupes = await api("POST", `/vaults/${id.vault}/file-ingests/check-dupes`, aliceToken, {
      client_hashes: inputs.map((input) => input.hash),
    });
    expect(dupes.status).toBe(200);
    expect(new Set(asRecord(dupes.body).existing as string[])).toEqual(
      new Set(inputs.map((input) => input.hash)),
    );
  });

  it("resumes durable receipts and isolates concurrent batch cleanup", async () => {
    const { aliceToken } = currentFixture();
    const bytes = new TextEncoder().encode("# Shared bytes\n\nEach batch owns its staging object.");
    const hash = rawFileHash(bytes);
    const manifest = [
      {
        name: "shared.md",
        size: bytes.byteLength,
        hash,
        mimetype: "text/markdown",
      },
    ];

    for (const batchId of [id.m32StagedRun, id.m32StagedRunOther]) {
      const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
        batch_id: batchId,
        files: manifest,
      });
      expect(created.status).toBe(201);
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "text/markdown" }), "shared.md");
      const uploaded = await uploadApi(
        `/vaults/${id.vault}/file-ingests/${batchId}/files/${hash}`,
        aliceToken,
        form,
      );
      expect(uploaded.status).toBe(204);
    }

    const resumed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      aliceToken,
    );
    expect(resumed.status).toBe(200);
    expect(asArray(asRecord(resumed.body).files)[0]).toMatchObject({
      name: "shared.md",
      status: "uploaded",
    });
    expect(asRecord(resumed.body).targets).toEqual([]);

    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const cancelled = await mcp.call("cancel_job", { vault_id: id.vault, job_id: id.m32StagedRun });
    expect(asRecord(cancelled.result).structuredContent).toEqual({ job_id: id.m32StagedRun });
    expect(
      await fileExists(
        join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, hash),
      ),
    ).toBe(false);
    expect(
      await fileExists(
        join(currentState().storageRoot, "staging", id.vault, id.m32StagedRunOther, hash),
      ),
    ).toBe(true);

    const cancelledBatch = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      aliceToken,
    );
    expect(asRecord(cancelledBatch.body).status).toBe("cancelled");

    const committed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRunOther}/commit`,
      aliceToken,
    );
    expect(committed.status).toBe(200);
    const completed = await waitFor(
      () =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return (yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(fileIngestBatches)
                  .where(eq(fileIngestBatches.id, id.m32StagedRunOther)),
              )
              .pipe(Effect.orDie))[0];
          }),
        ),
      (batch) => batch?.status === "completed" || batch?.status === "failed",
    );
    expect(completed?.status).toBe("completed");
  });

  it("rejects raw uploads before reading the body unless the caller owns the declared target", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const bytes = new TextEncoder().encode("# Bounded\n\nThe manifest bounds this upload.");
    const hash = rawFileHash(bytes);
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [{ name: "bounded.md", size: bytes.byteLength, hash, mimetype: "text/markdown" }],
    });
    expect(created.status).toBe(201);

    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRunOther}/files/${hash}`,
        aliceToken,
      ),
    ).toBe(404);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
        bobToken,
      ),
    ).toBe(403);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${"d".repeat(64)}`,
        aliceToken,
      ),
    ).toBe(404);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
        aliceToken,
      ),
    ).toBe(400);

    const stagedPath = join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, hash);
    expect(await fileExists(stagedPath)).toBe(false);
    const resumed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      aliceToken,
    );
    expect(resumed.status).toBe(200);
    expect(asArray(asRecord(resumed.body).files)[0]).toMatchObject({ status: "pending" });

    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "text/markdown" }), "bounded.md");
    const uploaded = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
      aliceToken,
      form,
    );
    expect(uploaded.status).toBe(204);
    expect(await fileExists(stagedPath)).toBe(true);
    const replayed = await uploadEndlessBody(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
      aliceToken,
    );
    expect(replayed).toBe(204);
  });

  it("quotes the passage in user suggestions between owner direct ingest and editor proposals", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();

    const owner = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, aliceToken, {
      body: "Owner suggestion.",
      anchored_to: "Owner Anchor",
      anchored_section: "The passage the owner selected.",
    });
    expect(owner.status).toBe(201);
    expect(asRecord(owner.body).mode).toBe("ingested");
    const ownerText = await readVaultFile(id.vault, String(asRecord(owner.body).file_path));
    expect(ownerText).toContain("source_type: user");
    expect(ownerText).toContain("origin: user-suggestion");
    expect(ownerText).toContain("anchored_to: Owner Anchor");
    expect(ownerText).toContain("> The passage the owner selected.");
    expect(ownerText).toContain("Owner suggestion.");
    expect(ownerText).not.toContain("intent:");

    currentState().clock.set(new Date(initialTime.getTime() + 1000));
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const editor = await mcp.call("submit_suggestion", {
      vault_id: id.vault,
      body: "Editor suggestion.",
      anchored_to: "Editor Anchor",
      anchored_section: "The passage the editor selected.",
    });
    const editorResult = asRecord(asRecord(editor.result).structuredContent);
    expect(editorResult.mode).toBe("proposed");
    const editorPath = String(editorResult.file_path);
    const proposalRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(sourceProposals)
              .where(
                and(
                  eq(sourceProposals.vaultId, id.vault),
                  eq(sourceProposals.destPath, editorPath),
                ),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(proposalRows).toHaveLength(1);
    expect(proposalRows[0]).toMatchObject({
      status: "PENDING",
      contentType: "user_suggestion",
      sourceId: String(editorResult.id),
    });
    const staged = await readFile(
      join(currentState().storageRoot, "proposals", `${proposalRows[0]!.id}.md`),
      "utf8",
    );
    expect(staged).toContain("anchored_to: Editor Anchor");
    expect(staged).toContain("> The passage the editor selected.");
    expect(staged).toContain("Editor suggestion.");
    expect(staged).not.toContain("intent:");

    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(sourceProposals)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);

    const blank = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, aliceToken, {
      body: "   ",
    });
    expect(blank.status).toBe(400);
    expect(blank.body).toMatchObject({ detail: "body is empty" });

    const viewer = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, carolToken, {
      body: "Viewer suggestion",
    });
    expect(viewer.status).toBe(403);
  });

  it("persists immutable file-ingest manifests before upload", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .transaction((tx) =>
            seedSources(tx, [
              {
                id: id.m32SourceA,
                vaultId: id.vault,
                filePath: "raw/docs/a.md",
                fileHash: "file-a",
                bodyHash: "body-a",
                clientHash: hashA,
                sourceType: "document",
                tags: [],
                derivedExtras: {},
              },
              {
                id: id.m32SourceB,
                vaultId: id.vault,
                filePath: "raw/docs/b.md",
                fileHash: "file-b",
                bodyHash: "body-b",
                clientHash: hashA,
                sourceType: "document",
                tags: [],
                derivedExtras: {},
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const dupes = await api("POST", `/vaults/${id.vault}/file-ingests/check-dupes`, aliceToken, {
      client_hashes: [hashA, hashB],
    });
    expect(dupes.status).toBe(200);
    expect(asRecord(dupes.body).existing).toEqual([hashA, hashA]);

    const editorDupes = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/check-dupes`,
      bobToken,
      { client_hashes: [hashA] },
    );
    expect(editorDupes.status).toBe(403);

    const knownDuplicate = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRunOther,
      files: [{ name: "known.md", size: 10, hash: hashA, mimetype: "text/markdown" }],
    });
    expect(knownDuplicate.status).toBe(201);
    const knownFile = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return (yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(fileIngestFiles)
              .where(eq(fileIngestFiles.batchId, id.m32StagedRunOther)),
          )
          .pipe(Effect.orDie))[0];
      }),
    );
    expect(knownFile?.needsCompile).toBe(false);
    await api("POST", `/vaults/${id.vault}/compile/${id.m32StagedRunOther}/cancel`, aliceToken);

    const emptyCreate = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [],
    });
    expect(emptyCreate.status).toBe(400);
    expect(emptyCreate.body).toMatchObject({ detail: "no files provided" });

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) => d.delete(sourceDocuments))
          .pipe(Effect.orDie);
      }),
    );
    const manifest = [{ name: "a.md", size: 10, hash: hashA, mimetype: "text/markdown" }];
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(created.status).toBe(201);
    expect(asRecord(created.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      created_by: id.alice,
      status: "uploading",
    });

    const replayed = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(replayed.status).toBe(201);
    expect(asRecord(replayed.body).id).toBe(id.m32StagedRun);

    const conflicting = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [{ ...manifest[0], name: "different.md" }],
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body).toMatchObject({
      detail: "Batch ID is bound to a different manifest",
    });

    const visibleToMember = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      bobToken,
    );
    expect(visibleToMember.status).toBe(200);
    expect(asRecord(visibleToMember.body).targets).toEqual([]);
    const editorResume = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      bobToken,
    );
    expect(editorResume.status).toBe(403);

    const prematureCommit = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/commit`,
      aliceToken,
    );
    expect(prematureCommit.status).toBe(400);
    expect(prematureCommit.body).toMatchObject({ detail: "Waiting for uploads: a.md" });

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          runs: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)))
            .pipe(Effect.orDie),
          batches: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
          files: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(rows.runs[0]).toMatchObject({
      status: "running",
      currentPhase: "source_ingest",
      activeTaskId: null,
    });
    expect(rows.batches[0]).toMatchObject({
      createdBy: id.alice,
      status: "uploading",
    });
    expect(rows.files).toHaveLength(1);
    expect(rows.files[0]).toMatchObject({
      status: "pending",
      position: 0,
      needsCompile: true,
    });
    expect(await countTable(compileIntents)).toBe(0);
  });

  it("expires abandoned durable file-ingest batches", async () => {
    const { aliceToken } = currentFixture();
    const hash = "c".repeat(64);
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [
        {
          name: "abandoned.md",
          size: 12,
          hash,
          mimetype: "text/markdown",
        },
      ],
    });
    expect(created.status).toBe(201);

    currentState().clock.set(new Date(initialTime.getTime() + 25 * 60 * 60 * 1000));
    const reconciled = await runDb(
      Effect.gen(function* () {
        const batches = yield* FileIngestBatches;
        return yield* batches.reconcileOnce();
      }),
    );
    expect(reconciled.expired).toBe(1);

    const state = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          batch: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie))[0],
          file: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie))[0],
          run: (yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)))
            .pipe(Effect.orDie))[0],
        };
      }),
    );
    expect(state.batch).toMatchObject({
      status: "failed",
      error: "Upload expired before all files arrived",
    });
    expect(state.file).toMatchObject({ status: "failed" });
    expect(state.run).toMatchObject({ status: "failed", phaseStatus: "failed" });
    const admissions = await runDb(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) => d.select().from(sourceIncarnations))
          .pipe(Effect.orDie),
      ),
    );
    expect(
      admissions.find((admission) => admission.id === state.file?.sourceIncarnationId),
    ).toMatchObject({ deletedAt: expect.any(Date), completedAt: expect.any(Date) });
  });

  it("creates, lists, reads, and deletes owner-scoped personal references", async () => {
    const { aliceToken, bobToken } = currentFixture();
    let articleRequests = 0;
    await withLocalHttpServer(
      (request, response) => {
        if (request.url === "/article") {
          articleRequests += 1;
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end(
            '<html><head><title>Personal Article</title><meta name="author" content="Ada Lovelace"><meta property="article:published_time" content="2024-03-01"></head><body><article><p>First personal paragraph with enough detail for article extraction.</p><p>Second personal paragraph stays outside every vault corpus.</p><p>Third personal paragraph supports a BTW question.</p></article></body></html>',
          );
          return;
        }
        if (request.url === "/missing") {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("Missing file body.");
          return;
        }
        if (request.url === "/one/story" || request.url === "/two/story") {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          response.end(
            `<html><head><title>Story ${request.url}</title></head><body><article><p>Distinct story body for ${request.url} with enough words to extract.</p><p>Second paragraph keeps readability satisfied.</p></article></body></html>`,
          );
          return;
        }
        if (request.url === "/paper.pdf") {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end(
            pdfDocument({
              title: "Strategic Retreat",
              text: "A strategic retreat keeps the gains already won.",
            }),
          );
          return;
        }
        if (request.url === "/broken.pdf") {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end(Buffer.from("%PDF-1.7\nnot a document\n"));
          return;
        }
        response.writeHead(200, { "content-type": "application/zip" });
        response.end(Buffer.from("PK\u0003\u0004"));
      },
      async (origin) => {
        const created = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(created.status).toBe(201);
        const createdBody = asRecord(created.body);
        const referencePath = `refs/article-${createdBody.id}.md`;
        expect(createdBody).toMatchObject({
          file_path: referencePath,
          title: "Personal Article",
          url: `${origin}/article`,
          origin: new URL(origin).host,
          author: "Ada Lovelace",
          published: "2024-03-01",
        });

        const content = await readUserFile(id.alice, referencePath);
        expect(content).toContain("source_type: document");
        expect(content).toContain(`url: ${origin}/article`);
        expect(content).toContain("First personal paragraph");
        expect(content).toContain("^p0");
        expect(content).not.toContain("# Personal Article");

        const storedRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account
              .query((d) =>
                d.select().from(userDocuments).where(eq(userDocuments.userId, id.alice)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(storedRows).toHaveLength(1);
        expect(storedRows[0]).toMatchObject({
          filePath: referencePath,
          fileHash: fileContentHash(content),
          bodyHash: bodyContentHash(parseFrontmatter(content).body),
          title: "Personal Article",
          author: "Ada Lovelace",
          published: "2024-03-01",
        });
        expect(await countTable(sourceDocuments)).toBe(0);
        expect(await countTable(searchIndex)).toBe(0);
        expect(await countTable(compileIntents)).toBe(0);

        const mcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, aliceToken),
        );
        const duplicate = await mcp.call("save_reference", { url: `${origin}/article` });
        expect(asRecord(duplicate.result).structuredContent).toEqual(createdBody);
        expect(articleRequests).toBe(1);

        const listed = await api("GET", "/me/refs?limit=10&offset=0", aliceToken);
        expect(listed.status).toBe(200);
        expect(asRecord(listed.body)).toMatchObject({
          items: [createdBody],
          pagination: { limit: 10, offset: 0, total: 1 },
        });
        for (const [search, total] of [
          ["personal art", 1],
          ["LOVELACE", 1],
          ["  127.0.0.1  ", 1],
          ["/article", 1],
          ["no such reading", 0],
          ["%", 0],
          ["_ersonal", 0],
        ] as const) {
          const found = await api(
            "GET",
            `/me/refs?limit=10&offset=0&search=${encodeURIComponent(search)}`,
            aliceToken,
          );
          expect([search, asRecord(asRecord(found.body).pagination).total]).toEqual([
            search,
            total,
          ]);
        }
        expect(
          asRecord(
            asRecord(
              (await api("GET", "/me/refs?limit=10&offset=0&search=personal", bobToken)).body,
            ).pagination,
          ).total,
        ).toBe(0);
        expect(
          (await api("GET", `/me/refs?limit=10&offset=0&search=${"x".repeat(201)}`, aliceToken))
            .status,
        ).toBe(422);

        const read = await api(
          "GET",
          `/me/refs/doc?path=${encodeURIComponent(referencePath)}`,
          aliceToken,
        );
        expect(read.status).toBe(200);
        expect(asRecord(read.body)).toMatchObject({
          reference: createdBody,
        });
        expect(String(asRecord(read.body).body)).toContain("First personal paragraph");
        expect(
          asRecord((await mcp.call("list_references", { limit: 10, offset: 0 })).result)
            .structuredContent,
        ).toEqual(listed.body);
        expect(
          asRecord((await mcp.call("read_reference", { path: referencePath })).result)
            .structuredContent,
        ).toEqual(read.body);
        const otherMcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, bobToken),
        );
        expect(
          asRecord((await otherMcp.call("read_reference", { path: referencePath })).result).isError,
        ).toBe(true);

        const otherUser = await api(
          "GET",
          `/me/refs/doc?path=${encodeURIComponent(referencePath)}`,
          bobToken,
        );
        expect(otherUser.status).toBe(404);
        const traversal = await api("GET", "/me/refs/doc?path=refs%5Cescape.md", aliceToken);
        expect(traversal.status).toBe(400);

        const unsupported = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/unsupported`,
        });
        expect(unsupported.status).toBe(400);
        expect(String(asRecord(unsupported.body).detail)).toContain(
          "Unsupported URL content-type: application/zip",
        );

        const pdfCreated = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/paper.pdf`,
        });
        expect(pdfCreated.status).toBe(201);
        expect(asRecord(pdfCreated.body).title).toBe("Strategic Retreat");
        expect(await readUserFile(id.alice, String(asRecord(pdfCreated.body).file_path))).toContain(
          "A strategic retreat keeps the gains already won.",
        );

        const brokenPdf = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/broken.pdf`,
        });
        expect(brokenPdf.status).toBe(400);
        expect(String(asRecord(brokenPdf.body).detail)).toContain("Could not read PDF");

        const missingCreated = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/missing`,
        });
        expect(missingCreated.status).toBe(201);
        const missingPath = String(asRecord(missingCreated.body).file_path);
        await rm(join(currentState().storageRoot, "users", id.alice, missingPath));
        const missingFile = await api(
          "GET",
          `/me/refs/doc?path=${encodeURIComponent(missingPath)}`,
          aliceToken,
        );
        expect(missingFile.status).toBe(404);

        const storyOne = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/one/story`,
        });
        expect(storyOne.status).toBe(201);
        const storyOnePath = `refs/story-${asRecord(storyOne.body).id}.md`;
        expect(asRecord(storyOne.body).file_path).toBe(storyOnePath);
        const storyTwo = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/two/story`,
        });
        expect(storyTwo.status).toBe(201);
        const storyTwoPath = String(asRecord(storyTwo.body).file_path);
        expect(storyTwoPath).toBe(`refs/story-${asRecord(storyTwo.body).id}.md`);
        const storyOneRead = await api(
          "GET",
          `/me/refs/doc?path=${encodeURIComponent(storyOnePath)}`,
          aliceToken,
        );
        expect(storyOneRead.status).toBe(200);
        expect(asRecord(asRecord(storyOneRead.body).reference).url).toBe(`${origin}/one/story`);
        const storyTwoRead = await api("GET", `/me/refs/doc?path=${storyTwoPath}`, aliceToken);
        expect(storyTwoRead.status).toBe(200);
        expect(asRecord(asRecord(storyTwoRead.body).reference).url).toBe(`${origin}/two/story`);

        const deleted = await mcp.call("delete_reference", { reference_id: createdBody.id });
        expect(asRecord(deleted.result).structuredContent).toEqual({
          reference_id: createdBody.id,
        });
        expect(await userFileExists(id.alice, referencePath)).toBe(false);
        const deletedAgain = await api("DELETE", `/me/refs/${createdBody.id}`, aliceToken);
        expect(deletedAgain.status).toBe(404);
      },
    );
  });

  it("keeps concurrent same-basename imports separate and accepts one reference per URL", async () => {
    const { aliceToken } = currentFixture();
    const waiting: (() => void)[] = [];
    const release = () => {
      for (const respond of waiting.splice(0)) respond();
    };
    let flushEarly = false;
    await withLocalHttpServer(
      (request, response) => {
        waiting.push(() => {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end(`The source at ${request.url} retains its own distinct text.`);
        });
        if (waiting.length === 2 || flushEarly) release();
      },
      async (origin) => {
        const retainedPaths = new Set<string>();
        for (const urls of [
          ["/one/story", "/two/story"],
          ["/same/story", "/same/story"],
        ]) {
          flushEarly = false;
          const settled = await Promise.allSettled(
            urls.map(async (path) => {
              try {
                return await api("POST", "/me/refs", aliceToken, { url: `${origin}${path}` });
              } finally {
                flushEarly = true;
                release();
              }
            }),
          );
          const results = settled.map((result) => {
            if (result.status === "rejected") throw result.reason;
            return result.value;
          });
          const duplicate = urls[0] === urls[1];
          expect(results.map((result) => result.status).sort()).toEqual(
            duplicate ? [200, 201] : [201, 201],
          );
          const references = results.map((result) => asRecord(result.body));
          expect(new Set(references.map((reference) => reference.id)).size).toBe(duplicate ? 1 : 2);
          for (const [position, reference] of references.entries()) {
            const path = `refs/story-${reference.id}.md`;
            expect(reference.file_path).toBe(path);
            expect(await readUserFile(id.alice, path)).toContain(
              `The source at ${urls[position]} retains its own distinct text.`,
            );
            retainedPaths.add(path.slice("refs/".length));
          }
        }
        expect(await countTable(userDocuments)).toBe(3);
        expect(
          (await readdir(join(currentState().storageRoot, "users", id.alice, "refs"))).sort(),
        ).toEqual([...retainedPaths].sort());
      },
    );
  });

  it("renames personal references, trims titles, and clears them to null", async () => {
    const { aliceToken, bobToken } = currentFixture();
    await withLocalHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          "<html><head><title>Renamable Article</title></head><body><article><p>Renamable first paragraph with enough detail for article extraction.</p><p>Renamable second paragraph stays outside every vault corpus.</p></article></body></html>",
        );
      },
      async (origin) => {
        const created = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(created.status).toBe(201);
        expect(asRecord(created.body).title).toBe("Renamable Article");
        const referencePath = String(asRecord(created.body).file_path);
        const contentBefore = await readUserFile(id.alice, referencePath);

        const renamed = await api("PATCH", `/me/refs/${asRecord(created.body).id}`, aliceToken, {
          title: "  Cleaned Up Title  ",
        });
        expect(renamed.status).toBe(200);
        expect(asRecord(renamed.body)).toMatchObject({
          file_path: referencePath,
          title: "Cleaned Up Title",
        });

        // The stored markdown is untouched; only the user_documents row moves.
        expect(await readUserFile(id.alice, referencePath)).toBe(contentBefore);
        const storedRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account
              .query((d) =>
                d.select().from(userDocuments).where(eq(userDocuments.userId, id.alice)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(storedRows).toHaveLength(1);
        expect(storedRows[0]).toMatchObject({
          filePath: referencePath,
          title: "Cleaned Up Title",
        });

        const cleared = await api("PATCH", `/me/refs/${asRecord(created.body).id}`, aliceToken, {
          title: "   ",
        });
        expect(cleared.status).toBe(200);
        expect(asRecord(cleared.body).title).toBeNull();

        const mcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, aliceToken),
        );
        const explicitNull = await mcp.call("rename_reference", {
          reference_id: asRecord(created.body).id,
          title: null,
        });
        expect(asRecord(asRecord(explicitNull.result).structuredContent).title).toBeNull();

        const otherUser = await api("PATCH", `/me/refs/${asRecord(created.body).id}`, bobToken, {
          title: "Sneaky",
        });
        expect(otherUser.status).toBe(404);

        const traversal = await api("PATCH", "/me/refs/not-a-reference-id", aliceToken, {
          title: "X",
        });
        expect(traversal.status).toBe(422);

        const missing = await api(
          "PATCH",
          "/me/refs/018f6a2e-0000-7000-8000-00000000dead",
          aliceToken,
          { title: "X" },
        );
        expect(missing.status).toBe(404);
      },
    );
  });

  it("reflects reference renames in session origin titles", async () => {
    const { aliceToken } = currentFixture();
    await withLocalHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          "<html><head><title>Origin Title Article</title></head><body><article><p>Origin title first paragraph with enough detail for article extraction.</p><p>Origin title second paragraph stays outside every vault corpus.</p></article></body></html>",
        );
      },
      async (origin) => {
        const created = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(created.status).toBe(201);
        expect(asRecord(created.body).title).toBe("Origin Title Article");
        const referencePath = String(asRecord(created.body).file_path);

        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db.account
              .write((d) =>
                d.insert(sessions).values({
                  id: decodeSessionId("00000000-0000-4000-8000-00000000d002"),
                  vaultId: id.vault,
                  userId: id.alice,
                  query: "Anchored session on the reference",
                  origin: {
                    kind: "document",
                    doc_path: referencePath,
                    origin_scope: "personal",
                    passage: {
                      quote:
                        "Origin title first paragraph with enough detail for article extraction.",
                      context:
                        "Origin title first paragraph with enough detail for article extraction.",
                      section: null,
                      occurrence: 1,
                    },
                  },
                  createdAt: new Date("2026-07-11T09:00:00.000Z"),
                  updatedAt: new Date("2026-07-11T09:05:00.000Z"),
                }),
              )
              .pipe(Effect.orDie);
          }),
        );
        await runDb(
          savedConversation(id.vault, decodeSessionId("00000000-0000-4000-8000-00000000d002"), [
            Schema.decodeUnknownSync(ConversationTurnFixture)({
              replyId: randomUUID(),
              exchangeId: randomUUID(),
              question: "Anchored session on the reference",
              answer: "Anchored answer.",
              timestamp: "2026-07-11T09:05:00.000Z",
            }),
          ]),
        );

        const before = await api(
          "GET",
          `/vaults/${id.vault}/sessions/by-origin?doc_path=${encodeURIComponent(referencePath)}`,
          aliceToken,
        );
        expect(before.status).toBe(200);
        expect(asRecord(asRecord(asArray(before.body)[0]).session)).toMatchObject({
          id: decodeSessionId("00000000-0000-4000-8000-00000000d002"),
          origin_title: "Origin Title Article",
        });

        const renamed = await api("PATCH", `/me/refs/${asRecord(created.body).id}`, aliceToken, {
          title: "Renamed Origin Article",
        });
        expect(renamed.status).toBe(200);

        const after = await api(
          "GET",
          `/vaults/${id.vault}/sessions/by-origin?doc_path=${encodeURIComponent(referencePath)}`,
          aliceToken,
        );
        expect(after.status).toBe(200);
        expect(asRecord(asRecord(asArray(after.body)[0]).session)).toMatchObject({
          id: decodeSessionId("00000000-0000-4000-8000-00000000d002"),
          origin_title: "Renamed Origin Article",
        });
      },
    );
  });

  it("promotes personal references as idempotent owner-scoped copies", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    await withLocalHttpServer(
      (request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          `<html><head><title>Promoted Reference</title></head><body><article><p>Promoted body for ${request.url} remains byte-identical to the personal reference.</p><p>A second paragraph carries another stable block anchor.</p></article></body></html>`,
        );
      },
      async (origin) => {
        const created = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/promoted`,
        });
        expect(created.status).toBe(201);
        const createdReference = asRecord(created.body);
        const referenceId = String(createdReference.id);
        const referencePath = String(createdReference.file_path);
        const personalBefore = await readUserFile(id.alice, referencePath);
        const sourceId = sourceIdForKey(id.vault, `reference:${referenceId}`);
        const sourcePath = `raw/docs/promoted-${referenceId}-${sourceId}.md`;

        const promoted = await api("POST", `/vaults/${id.vault}/ingest/reference`, aliceToken, {
          path: referencePath,
        });
        expect(promoted.status).toBe(201);
        expect(promoted.body).toEqual({ id: sourceId, file_path: sourcePath });
        const promotedText = await readVaultFile(id.vault, sourcePath);
        expect(parseFrontmatter(promotedText).body).toBe(parseFrontmatter(personalBefore).body);

        const rows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(sourceDocuments)
                  .where(
                    and(eq(sourceDocuments.vaultId, id.vault), eq(sourceDocuments.id, sourceId)),
                  ),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          bodyHash: bodyContentHash(parseFrontmatter(personalBefore).body),
          url: `${origin}/promoted`,
          origin: new URL(origin).host,
        });
        expect(await countTable(compileIntents)).toBe(1);
        expect(await countTable(userDocuments)).toBe(1);
        expect(await readUserFile(id.alice, referencePath)).toBe(personalBefore);

        const mcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, aliceToken),
        );
        const repeated = await mcp.call("promote_reference", {
          vault_id: id.vault,
          path: referencePath,
        });
        expect(asRecord(repeated.result).structuredContent).toEqual(promoted.body);
        expect(await countTable(sourceDocuments)).toBe(1);
        expect(await countTable(compileIntents)).toBe(1);

        const outsider = await api("POST", "/me/refs", malloryToken, {
          url: `${origin}/outsider`,
        });
        expect(outsider.status).toBe(201);
        const forbidden = await api("POST", `/vaults/${id.vault}/ingest/reference`, malloryToken, {
          path: String(asRecord(outsider.body).file_path),
        });
        expect(forbidden.status).toBe(403);

        const missing = await api("POST", `/vaults/${id.vault}/ingest/reference`, aliceToken, {
          path: "refs/unknown.md",
        });
        expect(missing.status).toBe(404);
      },
    );
  });

  it("accepts durable jobs/url with owner guard, stable identity, retry, and terminal failures", async () => {
    const { aliceToken, carolToken, malloryToken } = currentFixture();
    let releaseSlowResponse: (() => void) | undefined;
    let markSlowRequestStarted: (() => void) | undefined;
    const slowRequestStarted = new Promise<void>((resolve) => {
      markSlowRequestStarted = resolve;
    });
    await withLocalHttpServer(
      (request, response) => {
        if (request.url === "/slow") {
          response.writeHead(200, { "content-type": "text/plain" });
          releaseSlowResponse = () => response.end("Durably accepted slow URL body.");
          markSlowRequestStarted?.();
          return;
        }
        if (request.url === "/ok") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Local Article</title></head><body><main><h1>Local Article</h1><p>Converted paragraph.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/one/report") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Report Alpha</title></head><body><main><p>Alpha report body remains its own source.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/two/report?version=2") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Report Beta</title></head><body><main><p>Beta report body must coexist with alpha.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/reconcile") {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("Recovered URL operation body.");
          return;
        }
        if (request.url === "/pdf") {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end(Buffer.from("%PDF-1.7\nnot indexed\n"));
          return;
        }
        response.writeHead(500, { "content-type": "text/plain" });
        response.end("failed");
      },
      async (origin) => {
        const slowUrl = `${origin}/slow`;
        const acceptedSlow = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlSlowRun,
          url: slowUrl,
        });
        expect(acceptedSlow.status).toBe(201);
        expect(asRecord(acceptedSlow.body)).toMatchObject({
          id: id.m32UrlSlowRun,
          status: "pending",
          phase_status: "started",
        });
        await slowRequestStarted;
        const acceptedRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(urlIngestRequests)
                  .where(eq(urlIngestRequests.id, id.m32UrlSlowRun)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(acceptedRows[0]).toMatchObject({
          id: id.m32UrlSlowRun,
          createdBy: id.alice,
          canonicalUrl: slowUrl,
        });
        if (releaseSlowResponse === undefined) {
          throw new Error("slow URL request was not held");
        }
        releaseSlowResponse();
        await waitForPipelineRun(id.m32UrlSlowRun, (row) => row.phaseStatus === "completed");
        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db
              .vault(id.vault)
              .write((d) =>
                d
                  .update(compileIntents)
                  .set({ dispatchedAt: sql`now()`, satisfiedAt: sql`now()` })
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlSlowRun)),
              )
              .pipe(Effect.orDie);
          }),
        );

        const mcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, aliceToken),
        );
        const ownerSuccess = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlRun,
          url: `${origin}/ok#ignored-fragment`,
        });
        expect(ownerSuccess.status).toBe(201);
        expect(asRecord(ownerSuccess.body)).toMatchObject({
          id: id.m32UrlRun,
          trigger: "url",
          status: "pending",
          current_phase: "source_ingest",
          phase_status: "started",
        });
        await waitForPipelineRun(
          id.m32UrlRun,
          (row) => row.currentPhase === "source_ingest" && row.phaseStatus === "completed",
        );

        const mcpReplay = await mcp.call("ingest_url", {
          vault_id: id.vault,
          job_id: id.m32UrlRun,
          url: `${origin}/ok#another-fragment`,
        });
        expect(asRecord(mcpReplay.result).structuredContent).toMatchObject({ id: id.m32UrlRun });
        const canonicalUrl = `${origin}/ok`;
        const sourceId = sourceIdForKey(id.vault, `url:${canonicalUrl}`);
        expect(asRecord(ownerSuccess.body).source_id).toBe(sourceId);
        const ownerJob = await api("GET", `/vaults/${id.vault}/jobs/${id.m32UrlRun}`, aliceToken);
        expect(asRecord(ownerJob.body)).toMatchObject({ trigger: "url", source_id: sourceId });
        const sourcePath = `raw/docs/ok-${sourceId}.md`;
        const markdown = await readVaultFile(id.vault, sourcePath);
        const incarnationId = decodeUuid(parseFrontmatter(markdown).frontmatter.source_incarnation);
        expect(markdown).toBe(
          `---\nsource_id: ${sourceId}\ncanonical_url: ${canonicalUrl}\nsource_type: document\nurl: ${canonicalUrl}\norigin: ${new URL(origin).host}\nsource_incarnation: ${incarnationId}\n---\n# Local Article\n\nConverted paragraph. ^p0\n`,
        );

        const successRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            const sourceRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(sourceDocuments).where(eq(sourceDocuments.id, sourceId)),
              )
              .pipe(Effect.orDie);
            const intentRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(compileIntents)
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlRun)),
              )
              .pipe(Effect.orDie);
            const runRows = yield* db
              .vault(id.vault)
              .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlRun)))
              .pipe(Effect.orDie);
            const requestRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(urlIngestRequests).where(eq(urlIngestRequests.id, id.m32UrlRun)),
              )
              .pipe(Effect.orDie);
            return { sourceRows, intentRows, runRows, requestRows };
          }),
        );
        expect(successRows.sourceRows).toHaveLength(1);
        expect(successRows.sourceRows[0]).toMatchObject({
          id: sourceId,
          incarnationId,
          filePath: sourcePath,
          sourceType: "document",
          url: canonicalUrl,
          canonicalUrl,
        });
        expect(successRows.intentRows).toHaveLength(1);
        expect(successRows.runRows[0]?.compileIntentId).toBe(successRows.intentRows[0]?.id);
        expect(successRows.requestRows[0]).toMatchObject({
          id: id.m32UrlRun,
          sourceIncarnationId: incarnationId,
          createdBy: id.alice,
          canonicalUrl,
        });
        expect(successRows.requestRows[0]?.dispatchedAt).not.toBeNull();

        const viewerDenied = await api("POST", `/vaults/${id.vault}/jobs/url`, carolToken, {
          job_id: "00000000-0000-4000-8000-000000013198",
          url: canonicalUrl,
        });
        expect(viewerDenied.status).toBe(403);

        const alphaUrl = `${origin}/one/report`;
        const betaUrl = `${origin}/two/report?version=2`;
        const alphaId = sourceIdForKey(id.vault, `url:${alphaUrl}`);
        const betaId = sourceIdForKey(id.vault, `url:${betaUrl}`);
        const alphaPath = `raw/docs/report-${alphaId}.md`;
        const betaPath = `raw/docs/report-${betaId}.md`;
        const alpha = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlCollisionA,
          url: alphaUrl,
        });
        const beta = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlCollisionB,
          url: betaUrl,
        });
        expect([alpha.status, beta.status]).toEqual([201, 201]);
        await Promise.all([
          waitForPipelineRun(id.m32UrlCollisionA, (row) => row.phaseStatus === "completed"),
          waitForPipelineRun(id.m32UrlCollisionB, (row) => row.phaseStatus === "completed"),
        ]);
        expect(await readVaultFile(id.vault, alphaPath)).toContain(
          "Alpha report body remains its own source.",
        );
        expect(await readVaultFile(id.vault, betaPath)).toContain(
          "Beta report body must coexist with alpha.",
        );

        const replay = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlReplayRun,
          url: alphaUrl,
        });
        expect(replay.status).toBe(201);
        await waitForPipelineRun(id.m32UrlReplayRun, (row) => row.phaseStatus === "completed");
        const collisionRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(sourceDocuments).where(eq(sourceDocuments.vaultId, id.vault)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(collisionRows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: alphaId, filePath: alphaPath, canonicalUrl: alphaUrl }),
            expect.objectContaining({ id: betaId, filePath: betaPath, canonicalUrl: betaUrl }),
          ]),
        );
        expect(collisionRows.filter((row) => row.id === alphaId)).toHaveLength(1);

        const failed = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlFailRun,
          url: `${origin}/fail`,
        });
        expect(failed.status).toBe(201);
        await waitForPipelineRun(id.m32UrlFailRun, (row) => row.status === "failed");
        const failedRuns = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlFailRun)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(failedRuns).toHaveLength(1);
        expect(failedRuns[0]).toMatchObject({
          status: "failed",
          currentPhase: "source_ingest",
          phaseStatus: "failed",
        });
        expect(failedRuns[0]?.error).toContain("Failed to fetch URL: HTTP 500");

        const pdfFailed = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlPdfRun,
          url: `${origin}/pdf`,
        });
        expect(pdfFailed.status).toBe(201);
        await waitForPipelineRun(id.m32UrlPdfRun, (row) => row.status === "failed");
        const pdfRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            const runRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlPdfRun)),
              )
              .pipe(Effect.orDie);
            const sourceRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(sourceDocuments)
                  .where(
                    and(
                      eq(sourceDocuments.vaultId, id.vault),
                      eq(sourceDocuments.canonicalUrl, `${origin}/pdf`),
                    ),
                  ),
              )
              .pipe(Effect.orDie);
            const intentRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(compileIntents)
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlPdfRun)),
              )
              .pipe(Effect.orDie);
            return { runRows, sourceRows, intentRows };
          }),
        );
        expect(pdfRows.runRows).toHaveLength(1);
        expect(pdfRows.runRows[0]).toMatchObject({
          status: "failed",
          currentPhase: "source_ingest",
          phaseStatus: "failed",
        });
        expect(pdfRows.runRows[0]?.error).toContain("Could not read PDF");
        expect(pdfRows.sourceRows).toHaveLength(0);
        expect(pdfRows.intentRows).toHaveLength(0);

        const retried = await api(
          "POST",
          `/vaults/${id.vault}/jobs/${id.m32UrlFailRun}/retry`,
          aliceToken,
          { job_id: id.m32UrlRetryRun },
        );
        expect(retried.status).toBe(201);
        expect(asRecord(retried.body)).toMatchObject({
          id: id.m32UrlRetryRun,
          trigger: "url",
          status: "pending",
        });
        const retriedRun = await waitForPipelineRun(
          id.m32UrlRetryRun,
          (row) => row.status === "failed",
        );
        expect(retriedRun.error).toContain("Failed to fetch URL: HTTP 500");
        const repeated = await mcp.call("retry_url_job", {
          vault_id: id.vault,
          job_id: id.m32UrlFailRun,
          next_job_id: id.m32UrlRetryRun,
        });
        expect(asRecord(repeated.result).structuredContent).toMatchObject({
          id: id.m32UrlRetryRun,
        });

        const reconciledUrl = `${origin}/reconcile`;
        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db
              .vault(id.vault)
              .write((d) =>
                d.insert(pipelineRuns).values({
                  id: id.m32UrlReconcileRun,
                  vaultId: id.vault,
                  trigger: "url",
                  status: "pending",
                  currentPhase: "source_ingest",
                  phaseStatus: "started",
                  activeTaskId: id.m32UrlReconcileRun,
                  activeTaskType: "url_ingest",
                }),
              )
              .pipe(Effect.orDie);
            yield* db.vault(id.vault).transaction((tx) =>
              Effect.gen(function* () {
                const sourceId = sourceIdForKey(id.vault, `url:${reconciledUrl}`);
                const source = yield* admitSource(
                  tx,
                  id.vault,
                  sourceId,
                  `raw/docs/reconcile-${sourceId}.md`,
                );
                yield* tx.insert(urlIngestRequests).values({
                  id: id.m32UrlReconcileRun,
                  createdBy: id.alice,
                  canonicalUrl: reconciledUrl,
                  sourceIncarnationId: source.incarnationId,
                });
              }),
            );
            const urlIngest = yield* UrlIngestService;
            expect(yield* urlIngest.reconcileOnce()).toBe(1);
          }),
        );
        await waitForPipelineRun(id.m32UrlReconcileRun, (row) => row.phaseStatus === "completed");
        const reconciledSourceId = sourceIdForKey(id.vault, `url:${reconciledUrl}`);
        expect(
          await readVaultFile(id.vault, `raw/docs/reconcile-${reconciledSourceId}.md`),
        ).toContain("Recovered URL operation body.");

        const denied = await api("POST", `/vaults/${id.vault}/jobs/url`, malloryToken, {
          job_id: "00000000-0000-4000-8000-000000013199",
          url: `${origin}/ok`,
        });
        expect(denied.status).toBe(403);
      },
    );
  });

  it("promotes exchanges through owner ingest and editor proposals with corrected 404s", async () => {
    const { aliceToken, bobToken, carolToken, malloryToken } = currentFixture();
    const sessionId = await createSessionForTest(
      id.alice,
      "promote-key",
      {
        id: EX_PROMOTE,
        query: "What should be promoted?",
        answer: "Promoted answer body.",
      },
      {
        doc_path: "raw/books/capital.md",
        kind: "document",
        origin_scope: "vault",
        passage: {
          quote: "anchor quote",
          context: "Full paragraph",
          section: null,
          occurrence: 1,
        },
      },
    );
    currentState().clock.set(new Date("2026-07-10T12:01:00.000Z"));
    const editorSessionId = await createSessionForTest(id.bob, "editor-promote-key", {
      id: EX_PROPOSAL,
      query: "What should editors propose?",
      answer: "Proposal answer body.",
    });

    const ownerSourceId = sourceIdForKey(id.vault, `session:${sessionId}:${EX_PROMOTE}`);
    const ownerSourcePath = `raw/sessions/${EX_PROMOTE}-${ownerSourceId}.md`;
    const ownerPromote = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${sessionId}/exchanges/${EX_PROMOTE}/promote`,
      aliceToken,
    );
    expect(ownerPromote.status).toBe(201);
    expect(ownerPromote.body).toEqual({
      mode: "ingested",
      path: ownerSourcePath,
      title: null,
      document_id: ownerSourceId,
      proposal_id: null,
    });
    const promotedMarkdown = await readVaultFile(id.vault, ownerSourcePath);
    const incarnationId = decodeUuid(
      parseFrontmatter(promotedMarkdown).frontmatter.source_incarnation,
    );
    expect(promotedMarkdown).toBe(
      `---\nsource_id: ${ownerSourceId}\nsource_type: session\norigin: session-exchange\nsession_id: 019f4be6-1e00-7607-8809-0a0b0c0d0e0f\nexchange_id: ${EX_PROMOTE}\nsession_query: What should be promoted?\nsource_doc_path: raw/books/capital.md\nsource_anchor: anchor quote\nsource_incarnation: ${incarnationId}\n---\nPromoted answer body. ^p0\n`,
    );
    const promotedRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(sourceDocuments)
              .where(
                and(eq(sourceDocuments.vaultId, id.vault), eq(sourceDocuments.id, ownerSourceId)),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(promotedRows).toHaveLength(1);
    expect(promotedRows[0]).toMatchObject({
      incarnationId,
      sourceType: "session",
      origin: "session-exchange",
      provenanceSessionId: sessionId,
      provenanceExchangeId: EX_PROMOTE,
      provenanceSessionQuery: "What should be promoted?",
      provenanceSourceDocPath: "raw/books/capital.md",
      provenanceSourceAnchor: "anchor quote",
    });
    expect(await countTable(compileIntents)).toBe(1);

    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const ownerReplay = await ownerMcp.call("promote_answer", {
      vault_id: id.vault,
      session_id: sessionId,
      exchange_id: EX_PROMOTE,
    });
    expect(asRecord(ownerReplay.result).structuredContent).toMatchObject({
      mode: "ingested",
      path: ownerSourcePath,
      title: null,
      document_id: promotedRows[0]?.id,
    });

    const editorSourceId = sourceIdForKey(id.vault, `session:${editorSessionId}:${EX_PROPOSAL}`);
    const editorSourcePath = `raw/sessions/${EX_PROPOSAL}-${editorSourceId}.md`;
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const editorPromote = await editorMcp.call("promote_answer", {
      vault_id: id.vault,
      session_id: editorSessionId,
      exchange_id: EX_PROPOSAL,
    });
    const editorBody = asRecord(asRecord(editorPromote.result).structuredContent);
    expect(editorBody).toMatchObject({
      mode: "proposed",
      path: editorSourcePath,
      title: null,
    });
    const proposalId = decodeUuid(editorBody.proposal_id);
    const proposalRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(sourceProposals)
              .where(
                and(eq(sourceProposals.vaultId, id.vault), eq(sourceProposals.id, proposalId)),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(proposalRows).toHaveLength(1);
    expect(proposalRows[0]).toMatchObject({
      status: "PENDING",
      contentType: "session",
      title: null,
      destPath: editorSourcePath,
      sourceId: editorSourceId,
    });
    const staged = await readFile(
      join(currentState().storageRoot, "proposals", `${proposalId}.md`),
      "utf8",
    );
    expect(staged).toContain("source_type: session");
    expect(staged).toContain(`exchange_id: ${EX_PROPOSAL}`);
    expect(staged).toContain("Proposal answer body. ^p0");
    expect(await countTable(compileIntents)).toBe(1);

    const editorReplay = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      bobToken,
    );
    expect(editorReplay.status).toBe(201);
    expect(editorReplay.body).toMatchObject({
      mode: "proposed",
      path: editorSourcePath,
      title: null,
      proposal_id: proposalId,
    });

    const viewerDenied = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      carolToken,
    );
    expect(viewerDenied.status).toBe(403);
    const nonMemberDenied = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      malloryToken,
    );
    expect(nonMemberDenied.status).toBe(403);
    const unauthenticated = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
    );
    expect(unauthenticated.status).toBe(401);

    const wrongExchange = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${sessionId}/exchanges/${EX_MISSING}/promote`,
      aliceToken,
    );
    expect(wrongExchange.status).toBe(404);
    expect(wrongExchange.body).toMatchObject({ detail: "Exchange not found in session" });

    const missingSession = await api(
      "POST",
      `/vaults/${id.vault}/sessions/00000000-0000-4000-8000-00000000d0ff/exchanges/${EX_ANY}/promote`,
      aliceToken,
    );
    expect(missingSession.status).toBe(404);
    expect(missingSession.body).toMatchObject({ detail: "Session not found" });

    await writeVaultFile(id.vault, "sessions/00000000-0000-4000-8000-00000000d003.jsonl", "");
    const emptySession = await api(
      "POST",
      `/vaults/${id.vault}/sessions/00000000-0000-4000-8000-00000000d003/exchanges/${EX_ANY}/promote`,
      aliceToken,
    );
    expect(emptySession.status).toBe(404);
    expect(emptySession.body).toMatchObject({ detail: "Session not found" });

    const emptyAnswerSessionId = await createSessionForTest(id.alice, "empty-answer-key", {
      id: EX_EMPTY,
      query: "Empty answer",
      answer: "  ",
    });
    const emptyAnswer = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${emptyAnswerSessionId}/exchanges/${EX_EMPTY}/promote`,
      aliceToken,
    );
    expect(emptyAnswer.status).toBe(400);
    expect(emptyAnswer.body).toMatchObject({ detail: "Exchange has no answer yet" });
  });

  it("deletes vault DB cascades, uploads and link imports included, and local storage, keeping spend", async () => {
    const { aliceToken } = currentFixture();
    await seedSourceGraph();
    await writeVaultFile(id.vault, "wiki/capital.md", "# Capital\n");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.run,
              vaultId: id.vault,
              trigger: "manual",
              status: "completed",
              currentPhase: "render",
              phaseStatus: "completed",
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({ vaultId: id.vault, pipelineRunId: id.run }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values([
              {
                id: id.deleteUploadRun,
                vaultId: id.vault,
                trigger: "staged_files",
                status: "completed",
                currentPhase: "publish",
                phaseStatus: "completed",
              },
              {
                id: id.deleteUrlRun,
                vaultId: id.vault,
                trigger: "url",
                status: "completed",
                currentPhase: "publish",
                phaseStatus: "completed",
              },
            ]),
          )
          .pipe(Effect.orDie);
        yield* db.vault(id.vault).transaction((tx) =>
          Effect.gen(function* () {
            const uploaded = yield* admitSource(
              tx,
              id.vault,
              sourceIdForKey(id.vault, "upload:deleted-vault"),
              "raw/docs/uploaded.md",
            );
            yield* tx.insert(fileIngestBatches).values({
              id: id.deleteUploadRun,
              createdBy: id.alice,
              status: "completed",
              expiresAt: initialTime,
            });
            yield* tx.insert(fileIngestFiles).values({
              batchId: id.deleteUploadRun,
              position: 0,
              hash: rawFileHash(Buffer.from("uploaded")),
              name: "uploaded.md",
              size: 8,
              mimetype: "text/markdown",
              needsCompile: true,
              status: "completed",
              sourceIncarnationId: uploaded.incarnationId,
            });
            const linked = yield* admitSource(
              tx,
              id.vault,
              sourceIdForKey(id.vault, "url:https://example.test/deleted-vault"),
              "raw/docs/linked.md",
            );
            yield* tx.insert(urlIngestRequests).values({
              id: id.deleteUrlRun,
              createdBy: id.alice,
              canonicalUrl: "https://example.test/deleted-vault",
              sourceIncarnationId: linked.incarnationId,
            });
          }),
        );
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileCacheEntries).values({
              id: id.cache,
              vaultId: id.vault,
              phase: "extract",
              cacheKey: "k",
              value: {},
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(llmCostEvents).values({
              id: id.cost,
              userId: id.alice,
              vaultId: id.vault,
              eventType: "query.stream",
              costUsd: "0.010000",
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(sessions).values({
              id: id.session,
              vaultId: id.vault,
              userId: id.alice,
              query: "What is capital?",
              createdAt: initialTime,
              updatedAt: initialTime,
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(userDocuments).values({
              id: id.reference,
              userId: id.alice,
              filePath: "references/kept.md",
              fileHash: "file-hash",
              bodyHash: "body-hash",
              title: "Kept reference",
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(shares).values([
              {
                id: id.sessionShare,
                token: "session-share-token",
                subjectKind: "session",
                subjectId: decodeUuid(id.session),
                createdBy: id.alice,
              },
              {
                id: id.referenceShare,
                token: "reference-share-token",
                subjectKind: "reference",
                subjectId: id.reference,
                createdBy: id.alice,
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const deleted = await api("DELETE", `/vaults/${id.vault}`, aliceToken);
    expect(deleted.status).toBe(204);
    expect(await countTable(vaults)).toBe(0);
    expect(await countTable(vaultMemberships)).toBe(0);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(wikiArticles)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topics)).toBe(0);
    expect(await countTable(sessions)).toBe(1);
    expect(await countTable(sourceProposals)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    expect(await countTable(pipelineRuns)).toBe(0);
    expect(await countTable(fileIngestFiles)).toBe(0);
    expect(await countTable(urlIngestRequests)).toBe(0);
    expect(await countTable(sourceIncarnations)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileCacheEntries)).toBe(0);
    expect(await costRows()).toEqual([
      { userId: id.alice, vaultId: id.vault, costUsd: "0.010000" },
    ]);
    const remainingShares = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) => d.select({ id: shares.id }).from(shares))
          .pipe(Effect.orDie);
      }),
    );
    expect(remainingShares.map((row) => row.id)).toEqual([id.referenceShare]);
    expect(await countTable(userDocuments)).toBe(1);
    expect(await fileExists(join(currentState().storageRoot, "vaults", id.vault))).toBe(false);

    await resetDatabase();
    await resetStorage();
    fixture = await seedBase();
    await writeVaultFile(id.vault, "raw/docs/auth-cleanup.md", "cleanup");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(llmCostEvents).values({
              userId: id.alice,
              vaultId: id.vault,
              eventType: "query.stream",
              costUsd: "0.010000",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );
    const authDelete = await api("DELETE", "/auth/me", currentFixture().aliceToken, {
      confirm: "DELETE",
    });
    expect(authDelete.status).toBe(204);
    expect(await fileExists(join(currentState().storageRoot, "vaults", id.vault))).toBe(false);

    // A model call still in flight when the account went finishes and records its cost.
    await runDb(
      Effect.gen(function* () {
        const ledger = yield* CostLedger;
        const entry = {
          vaultId: id.vault,
          eventType: "compile",
          phase: "extract",
          model: "m",
        } as const;
        yield* ledger.record({ ...entry, userId: id.alice, promptTokens: 1, costUsd: 0.02 });
        yield* ledger.record({ ...entry, promptTokens: 1, costUsd: 0.03 });
      }).pipe(Effect.provide(CostLedgerLive)),
    );
    expect(await costRows()).toEqual([
      { userId: null, vaultId: id.vault, costUsd: "0.010000" },
      { userId: null, vaultId: id.vault, costUsd: "0.020000" },
      { userId: null, vaultId: id.vault, costUsd: "0.030000" },
    ]);
  });
});
