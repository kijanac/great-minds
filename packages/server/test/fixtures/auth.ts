import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authCodes,
  oidcIdentities,
  users,
  vaults,
  webauthnChallenges,
  webauthnCredentials,
  AccountDatabase,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./test-db.ts";
import { Email, Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, expect } from "vitest";
import { AuthService } from "../../src/accounts/auth.ts";
import { Oidc } from "../../src/accounts/oidc.ts";
import { ClockService, makeTestClock } from "../../src/platform/clock.ts";
import { AppConfig, type AppConfigShape } from "../../src/platform/config.ts";
import { StructuredLogger, StructuredLoggerLive } from "../../src/platform/logging.ts";
import { makeTestMailer } from "../../src/platform/mailer.ts";
import { startServer } from "../../src/server.ts";
import { makeAppLayer } from "../../src/app-layer.ts";
import { VaultDeletion } from "../../src/deletion.ts";
import { WebSessionService } from "../../src/accounts/web-sessions.ts";
import { authHeaders, sessionCredential } from "./web-session.ts";
import { replyHistoryTestDatabaseUrl, resetWorkflowQueue } from "./reply-history-database.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";

export const initialTime = new Date("2026-07-09T12:00:00.000Z");

export type TestDbServices =
  | AppConfig
  | AuthService
  | AccountDatabase
  | VaultFiles
  | VaultDeletion
  | ClockService
  | StructuredLogger
  | WebSessionService
  | Oidc;

export type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly mailer: ReturnType<typeof makeTestMailer>;
  readonly storageRoot: string;
};

export type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
  readonly cookies: readonly string[];
};

let state: TestState | undefined;

export const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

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

export const buildTestState = async (
  adjust: (config: AppConfigShape) => AppConfigShape = (c) => c,
) => {
  const clock = makeTestClock(initialTime);
  const mailer = makeTestMailer();
  await resetWorkflowQueue();
  const storageRoot = await mkdtemp(join(tmpdir(), "great-minds-auth-"));
  const configLayer = Layer.succeed(
    AppConfig,
    adjust(testConfig(replyHistoryTestDatabaseUrl, storageRoot)),
  );
  const appLayer = makeAppLayer({
    workflowEngine: TestWorkflowEngineLive,
    config: configLayer,
    clock: clock.layer,
    mailer: mailer.layer,
    logger: StructuredLoggerLive,
  });
  const started = await startServer({ layer: appLayer, host: "127.0.0.1", port: 0 });
  return { started, clock, mailer, storageRoot } satisfies TestState;
};

export const runDb = <A>(effect: Effect.Effect<A, unknown, TestDbServices>) =>
  currentState().started.runtime.runPromise(effect);

export const resetDatabase = () =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.account.write((d) => d.delete(authCodes)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(webauthnChallenges)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(webauthnCredentials)).pipe(Effect.orDie);
      yield* db.account.write((d) => d.delete(oidcIdentities)).pipe(Effect.orDie);
      yield* db.reset;
    }),
  );

export const api = async (
  method: string,
  path: string,
  body?: unknown,
  credential?: string,
  extra: Record<string, string> = {},
): Promise<ApiResponse> => {
  const headers = new Headers(extra);
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (credential !== undefined) {
    for (const [name, value] of Object.entries(authHeaders(credential))) headers.set(name, value);
  }
  const response = await fetch(`${currentState().started.url}/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = text === "" ? undefined : (JSON.parse(text) as unknown);
  return { status: response.status, body: parsed, text, cookies: response.headers.getSetCookie() };
};

export const raceCredential = (request: () => Promise<ApiResponse>) =>
  Promise.all([request(), request()]);

export const rawApi = async (
  method: string,
  path: string,
  body?: unknown,
): Promise<ApiResponse> => {
  const headers = new Headers();
  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(`${currentState().started.url}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = text === "" ? undefined : (JSON.parse(text) as unknown);
  return { status: response.status, body: parsed, text, cookies: response.headers.getSetCookie() };
};

export const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

export const asString = (value: unknown, label: string) => {
  if (typeof value !== "string") {
    throw new Error(`expected ${label} to be a string`);
  }
  return value;
};
export const uuid = Schema.decodeUnknownSync(Uuid);

export const asArray = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value;
};

export const sessionFrom = (response: ApiResponse) => {
  const cookie = response.cookies.find((line) => line.startsWith("gm_session="));
  if (cookie === undefined) throw new Error("expected a session cookie");
  return sessionCredential(cookie.slice("gm_session=".length).split(";")[0] ?? "");
};

export const latestCode = () => {
  const messages = currentState().mailer.sent;
  const message = messages[messages.length - 1];
  if (message === undefined) {
    throw new Error("expected a test email");
  }
  const match = /\b\d{6}\b/.exec(message.body);
  if (match === null) {
    throw new Error("expected a numeric sign-in code in test email");
  }
  const code = match[0];
  if (code === undefined) {
    throw new Error("expected regex capture");
  }
  return code;
};

export const firstRow = <A>(rows: readonly A[], label: string) => {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`expected ${label}`);
  }
  return row;
};

export const signIn = async (email: string) => {
  const request = await api("POST", "/auth/request-code", { email });
  expect(request.status).toBe(204);
  expect(request.text).toBe("");
  const verify = await api("POST", "/auth/verify-code", {
    email,
    code: latestCode(),
  });
  expect(verify.status).toBe(204);
  return sessionFrom(verify);
};

export const encodedClientData = (challenge: string, type: "webauthn.create" | "webauthn.get") =>
  Buffer.from(
    JSON.stringify({
      type,
      challenge,
      origin: "http://localhost:5173",
    }),
  ).toString("base64url");

export const failedRegistration = (challenge: string) => ({
  id: "ZmFrZS1jcmVkZW50aWFs",
  rawId: "ZmFrZS1jcmVkZW50aWFs",
  response: {
    clientDataJSON: encodedClientData(challenge, "webauthn.create"),
    attestationObject: "AA",
    transports: ["internal"],
  },
  authenticatorAttachment: "platform",
  clientExtensionResults: {},
  type: "public-key",
  name: "Test device",
});

export const failedAuthentication = (challenge: string) => ({
  id: "dW5rbm93bi1jcmVkZW50aWFs",
  rawId: "dW5rbm93bi1jcmVkZW50aWFs",
  response: {
    clientDataJSON: encodedClientData(challenge, "webauthn.get"),
    authenticatorData: "AA",
    signature: "AA",
  },
  authenticatorAttachment: "platform",
  clientExtensionResults: {},
  type: "public-key",
});

export const userByEmail = (email: string) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      const rows = yield* db.account
        .query((d) =>
          d
            .select()
            .from(users)
            .where(eq(users.email, Email.make(email)))
            .limit(1),
        )
        .pipe(Effect.orDie);
      return firstRow(rows, `user ${email}`);
    }),
  );

export const ownedVaultsEffect = (userId: Uuid) =>
  Effect.gen(function* () {
    const files = yield* VaultFiles;
    const perFile = yield* Effect.forEach(yield* files.all, (db) =>
      db.query((d) => d.select().from(vaults).where(eq(vaults.ownerId, userId))),
    );
    return perFile.flat();
  });

export const ownedVaults = (userId: Uuid) => runDb(ownedVaultsEffect(userId));

export const startTestState = async (adjust?: (config: AppConfigShape) => AppConfigShape) => {
  state = await buildTestState(adjust);
};

export const stopTestState = async () => {
  const current = state;
  state = undefined;
  if (current !== undefined) {
    await current.started.close();
    await rm(current.storageRoot, { recursive: true, force: true });
  }
};

export const browser = () => {
  const jar = new Map<string, string>();
  const go = async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set(
      "cookie",
      [headers.get("cookie"), ...[...jar].map(([name, value]) => `${name}=${value}`)]
        .filter(Boolean)
        .join("; "),
    );
    const response = await fetch(url, { ...init, headers, redirect: "manual" });
    for (const line of response.headers.getSetCookie()) {
      const [cookie = ""] = line.split(";");
      const at = cookie.indexOf("=");
      jar.set(cookie.slice(0, at), cookie.slice(at + 1));
    }
    return response;
  };
  const submit = async (url: string, page: Response) => {
    const html = await page.text();
    const action = /<form[^>]*action="([^"]+)"/.exec(html)?.[1] ?? url;
    const fields = Object.fromEntries(
      [...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map((match) => [match[1], match[2]]),
    );
    return go(new URL(action.replaceAll("&amp;", "&"), url).href, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields as Record<string, string>),
    });
  };
  return { go, submit };
};
export const form = (url: string, fields: Record<string, string>) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  }).then(async (response) => ({
    status: response.status,
    body: asRecord(await response.json()),
  }));

export const useAuth = () => {
  beforeAll(() => startTestState());

  beforeEach(async () => {
    const current = currentState();
    current.clock.set(initialTime);
    current.mailer.sent.length = 0;
    current.mailer.settings.configured = true;
    await resetDatabase();
  });

  afterAll(stopTestState);
};
