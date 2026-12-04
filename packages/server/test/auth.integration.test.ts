import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  apiKeys,
  authCodes,
  oidcIdentities,
  pipelineRuns,
  sourceProposals,
  urlIngestRequests,
  users,
  webSessions,
  vaultMemberships,
  vaults,
  webauthnChallenges,
  webauthnCredentials,
  AccountDatabase,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Email, Uuid } from "@great-minds/domain";
import { and, desc, eq, ne } from "drizzle-orm";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AuthService } from "../src/auth.ts";
import { Oidc } from "../src/oidc.ts";
import { ClockService, makeTestClock } from "../src/clock.ts";
import { AppConfig, type AppConfigShape } from "../src/config.ts";
import { StructuredLogger, StructuredLoggerLive } from "../src/logging.ts";
import { makeTestMailer } from "../src/mailer.ts";
import { startServer } from "../src/server.ts";
import { makeAppLayer } from "../src/app-layer.ts";
import { VaultsService } from "../src/vaults.ts";
import { WebSessionService } from "../src/web-sessions.ts";
import { openMcp, readMcpResponse as messageOf } from "./fixtures/mcp.ts";
import { authHeaders, issueSession, sessionCredential } from "./fixtures/web-session.ts";
import { type IssuerPerson, startOidcIssuer } from "./fixtures/oidc-issuer.ts";
import {
  replyHistoryTestDatabaseUrl,
  resetWorkflowQueue,
} from "./fixtures/reply-history-database.ts";
import { TestWorkflowEngineLive } from "./fixtures/workflow-engine.ts";

const initialTime = new Date("2026-07-09T12:00:00.000Z");

type TestDbServices =
  | AppConfig
  | AuthService
  | AccountDatabase
  | VaultFiles
  | VaultsService
  | ClockService
  | StructuredLogger
  | WebSessionService
  | Oidc;

type TestState = {
  readonly started: Awaited<ReturnType<typeof startServer>>;
  readonly clock: ReturnType<typeof makeTestClock>;
  readonly mailer: ReturnType<typeof makeTestMailer>;
  readonly storageRoot: string;
};

type ApiResponse = {
  readonly status: number;
  readonly body: unknown;
  readonly text: string;
  readonly cookies: readonly string[];
};

let state: TestState | undefined;

const currentState = () => {
  if (state === undefined) {
    throw new Error("test state is not initialized");
  }
  return state;
};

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
  storageBackend: "local",
  s3Endpoint: Option.none(),
  s3Region: Option.none(),
  s3AccessKeyId: Option.none(),
  s3SecretAccessKey: Option.none(),
  s3Bucket: Option.none(),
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

const buildTestState = async (adjust: (config: AppConfigShape) => AppConfigShape = (c) => c) => {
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

const runDb = <A>(effect: Effect.Effect<A, unknown, TestDbServices>) =>
  currentState().started.runtime.runPromise(effect);

const resetDatabase = () =>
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

const api = async (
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

const raceCredential = (request: () => Promise<ApiResponse>) => Promise.all([request(), request()]);

const rawApi = async (method: string, path: string, body?: unknown): Promise<ApiResponse> => {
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

const asRecord = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("expected object response");
  }
  return value as Record<string, unknown>;
};

const asString = (value: unknown, label: string) => {
  if (typeof value !== "string") {
    throw new Error(`expected ${label} to be a string`);
  }
  return value;
};
const uuid = Schema.decodeUnknownSync(Uuid);

const asArray = (value: unknown) => {
  if (!Array.isArray(value)) {
    throw new Error("expected array response");
  }
  return value;
};

const sessionFrom = (response: ApiResponse) => {
  const cookie = response.cookies.find((line) => line.startsWith("gm_session="));
  if (cookie === undefined) throw new Error("expected a session cookie");
  return sessionCredential(cookie.slice("gm_session=".length).split(";")[0] ?? "");
};

const latestCode = () => {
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

const firstRow = <A>(rows: readonly A[], label: string) => {
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`expected ${label}`);
  }
  return row;
};

const signIn = async (email: string) => {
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

const encodedClientData = (challenge: string, type: "webauthn.create" | "webauthn.get") =>
  Buffer.from(
    JSON.stringify({
      type,
      challenge,
      origin: "http://localhost:5173",
    }),
  ).toString("base64url");

const failedRegistration = (challenge: string) => ({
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

const failedAuthentication = (challenge: string) => ({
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

const userByEmail = (email: string) =>
  runDb(
    Effect.gen(function* () {
      const db = yield* testDb;
      const rows = yield* db.account
        .query((d) => d.select().from(users).where(eq(users.email, email)).limit(1))
        .pipe(Effect.orDie);
      return firstRow(rows, `user ${email}`);
    }),
  );

const ownedVaultsEffect = (userId: Uuid) =>
  Effect.gen(function* () {
    const files = yield* VaultFiles;
    const perFile = yield* Effect.forEach(yield* files.all, (db) =>
      db.query((d) => d.select().from(vaults).where(eq(vaults.ownerId, userId))),
    );
    return perFile.flat();
  });

const ownedVaults = (userId: Uuid) => runDb(ownedVaultsEffect(userId));

describe("auth HTTP integration", () => {
  beforeAll(async () => {
    state = await buildTestState();
  });

  beforeEach(async () => {
    const current = currentState();
    current.clock.set(initialTime);
    current.mailer.sent.length = 0;
    current.mailer.settings.configured = true;
    await resetDatabase();
  });

  afterAll(async () => {
    const current = state;
    state = undefined;
    if (current !== undefined) {
      await current.started.close();
      await rm(current.storageRoot, { recursive: true, force: true });
    }
  });

  it("requests codes, normalizes email, stores only hashes, invalidates older codes, and validates email input", async () => {
    const invalid = await api("POST", "/auth/request-code", { email: "not-email" });
    expect(invalid.status).toBe(422);
    expect(invalid.body).toMatchObject({ detail: "Invalid request body" });

    const oversizedEmail = `${"a".repeat(309)}@example.com`;
    const oversized = await api("POST", "/auth/request-code", { email: oversizedEmail });
    expect(oversized.status).toBe(422);
    expect(oversized.body).toMatchObject({ detail: "Invalid request body" });

    const first = await api("POST", "/auth/request-code", { email: "Person@Example.COM" });
    expect(first.status).toBe(204);
    const firstCode = latestCode();

    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const second = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(second.status).toBe(204);
    const secondCode = latestCode();
    expect(secondCode).toMatch(/^\d{6}$/);

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) =>
            d
              .select()
              .from(authCodes)
              .where(eq(authCodes.email, "person@example.com"))
              .orderBy(desc(authCodes.createdAt)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(rows).toHaveLength(2);
    const newest = firstRow(rows, "newest auth code");
    const older = rows[1];
    if (older === undefined) {
      throw new Error("expected older auth code");
    }
    expect(newest.codeHash).not.toBe(secondCode);
    expect(newest.codeHash).toMatch(/^[a-f0-9]{64}$/);
    expect(older.codeHash).not.toBe(firstCode);
    expect(older.used).toBe(true);
  });

  it("refuses to send a code when email is not set up, keeping earlier codes valid", async () => {
    const first = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(first.status).toBe(204);
    const code = latestCode();

    currentState().mailer.settings.configured = false;
    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const refused = await api("POST", "/auth/request-code", { email: "person@example.com" });
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({ _tag: "ServiceUnavailable" });

    const verified = await api("POST", "/auth/verify-code", { email: "person@example.com", code });
    expect(verified.status).toBe(204);
  });

  it("reports email sign-in as unavailable and accepts a code issued on the server", async () => {
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: true,
      email: true,
      passkey: true,
      oidc: null,
    });
    currentState().mailer.settings.configured = false;
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: true,
      email: false,
      passkey: true,
      oidc: null,
    });

    const email = Schema.decodeUnknownSync(Email)("operator@example.com");
    const code = await runDb(Effect.flatMap(AuthService, (auth) => auth.issueSignInCode(email)));
    expect(currentState().mailer.sent).toHaveLength(0);
    const verified = await api("POST", "/auth/verify-code", {
      email: "operator@example.com",
      code,
    });
    expect(verified.status).toBe(204);
    const reused = await api("POST", "/auth/verify-code", { email: "operator@example.com", code });
    expect(reused.status).toBe(401);
  });

  it("mounts auth only under /v1 and preserves framework wrong-method behavior", async () => {
    const root = await rawApi("GET", "/");
    expect(root.status).toBe(200);
    expect(root.body).toEqual({ status: "ok" });

    const rootHead = await rawApi("HEAD", "/");
    expect(rootHead.status).toBe(200);
    expect(rootHead.text).toBe("");

    const health = await rawApi("GET", "/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: "ok" });

    const unprefixed = await rawApi("POST", "/auth/request-code", {
      email: "mount@example.com",
    });
    expect(unprefixed.status).toBe(404);

    const wrongMethod = await rawApi("GET", "/v1/auth/request-code");
    expect(wrongMethod.status).toBe(404);
  });

  it("verifies codes, creates users and default vaults, and rejects wrong, used, and expired codes", async () => {
    await api("POST", "/auth/request-code", { email: "login@example.com" });
    const code = latestCode();
    const wrongCode = code === "000000" ? "999999" : "000000";
    const wrong = await api("POST", "/auth/verify-code", {
      email: "login@example.com",
      code: wrongCode,
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body).toMatchObject({ detail: "Incorrect code. 4 attempts left." });

    const verify = await api("POST", "/auth/verify-code", {
      email: "LOGIN@example.com",
      code,
    });
    expect(verify.status).toBe(204);
    expect(verify.text).toBe("");
    const [cookie] = verify.cookies;
    expect(cookie).toMatch(/^gm_session=[A-Za-z0-9_-]{43}; /);
    expect(cookie).toContain("Max-Age=2592000");
    expect(cookie).toContain("Path=/");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).not.toContain("Secure");
    const me = await api("GET", "/auth/me", undefined, sessionFrom(verify));
    expect(me.body).toMatchObject({ email: "login@example.com", key: null });

    const reuse = await api("POST", "/auth/verify-code", {
      email: "login@example.com",
      code,
    });
    expect(reuse.status).toBe(401);
    expect(reuse.body).toMatchObject({ detail: "Invalid or expired code" });

    const user = await userByEmail("login@example.com");
    const userVaults = await ownedVaults(user.id);
    expect(userVaults).toHaveLength(1);
    expect(firstRow(userVaults, "default vault").name).toBe("login@example.com's vault");

    await api("POST", "/auth/request-code", { email: "expired@example.com" });
    const expiredCode = latestCode();
    currentState().clock.set(new Date(initialTime.getTime() + 11 * 60 * 1000));
    const expired = await api("POST", "/auth/verify-code", {
      email: "expired@example.com",
      code: expiredCode,
    });
    expect(expired.status).toBe(401);
    expect(expired.body).toMatchObject({ detail: "Invalid or expired code" });
  });

  it("invalidates a sign-in code after five wrong guesses", async () => {
    const email = "guesses@example.com";
    await api("POST", "/auth/request-code", { email });
    const code = latestCode();
    const wrongCode = code === "000000" ? "999999" : "000000";
    const details: unknown[] = [];
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const wrong = await api("POST", "/auth/verify-code", { email, code: wrongCode });
      expect(wrong.status).toBe(401);
      details.push(asRecord(wrong.body).detail);
    }
    expect(details).toEqual([
      "Incorrect code. 4 attempts left.",
      "Incorrect code. 3 attempts left.",
      "Incorrect code. 2 attempts left.",
      "Incorrect code. 1 attempt left.",
      "Too many incorrect attempts. Request a new code.",
    ]);

    const correctAfterLimit = await api("POST", "/auth/verify-code", { email, code });
    expect(correctAfterLimit.status).toBe(401);
    expect(correctAfterLimit.body).toMatchObject({ detail: "Invalid or expired code" });
  });

  it("limits sign-in codes per email and per network, then purges expired requests", async () => {
    const at = (seconds: number) =>
      currentState().clock.set(new Date(initialTime.getTime() + seconds * 1000));
    const request = async (email: string) => {
      const response = await fetch(`${currentState().started.url}/v1/auth/request-code`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const text = await response.text();
      return {
        status: response.status,
        retryAfter: response.headers.get("retry-after"),
        body: text === "" ? undefined : (JSON.parse(text) as unknown),
      };
    };

    expect((await request("limits@example.com")).status).toBe(204);
    const resend = await request("limits@example.com");
    expect(resend).toMatchObject({
      status: 429,
      retryAfter: "60",
      body: {
        _tag: "TooManyRequests",
        detail: "A code was just sent. You can request another in 1 minute.",
        retry_after_seconds: 60,
      },
    });

    for (let send = 1; send < 10; send += 1) {
      at(send * 61);
      expect((await request("limits@example.com")).status).toBe(204);
    }
    at(10 * 61);
    const perEmail = await request("limits@example.com");
    expect(perEmail.status).toBe(429);
    expect(perEmail.body).toMatchObject({
      detail: "Too many sign-in codes were requested for this email. Try again in 24 hours.",
    });

    for (let other = 0; other < 20; other += 1) {
      expect((await request(`network-${other}@example.com`)).status).toBe(204);
    }
    const perNetwork = await request("one-more@example.com");
    expect(perNetwork.status).toBe(429);
    expect(perNetwork.body).toMatchObject({
      detail: "Too many sign-in codes were requested from this network. Try again in 50 minutes.",
    });
    expect(currentState().mailer.sent).toHaveLength(30);

    at(25 * 60 * 60);
    const purged = await runDb(Effect.flatMap(AuthService, (auth) => auth.purgeSignInCodesOnce()));
    expect(purged).toBe(30);
    expect((await request("limits@example.com")).status).toBe(204);
  });

  it("refuses sign-in and existing credentials while an account deletion is pending", async () => {
    const pair = await signIn("leaving@example.com");
    const user = await userByEmail("leaving@example.com");
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.account.write((d) =>
          d.update(users).set({ deletedAt: initialTime }).where(eq(users.id, user.id)),
        ),
      ),
    );

    const existing = await api("GET", "/auth/api-keys", undefined, pair);
    expect(existing.status).toBe(401);

    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    await api("POST", "/auth/request-code", { email: "leaving@example.com" });
    const signInAgain = await api("POST", "/auth/verify-code", {
      email: "leaving@example.com",
      code: latestCode(),
    });
    expect(signInAgain.status).toBe(401);
    expect(signInAgain.body).toMatchObject({ detail: "This account is being deleted" });
  });

  it("ends a browser session after 14 unused days or 30 days in all, and on sign-out", async () => {
    const at = (days: number) =>
      currentState().clock.set(new Date(initialTime.getTime() + days * 24 * 60 * 60 * 1000));
    const active = await signIn("active@example.com");
    const idle = await signIn("idle@example.com");
    const me = (credential: string) => api("GET", "/auth/me", undefined, credential);

    at(13);
    expect((await me(active)).status).toBe(200);
    at(15);
    expect((await me(active)).status).toBe(200);
    const unused = await me(idle);
    expect(unused.status).toBe(401);
    expect(unused.body).toMatchObject({ detail: "Your session has ended. Sign in again." });
    at(28);
    expect((await me(active)).status).toBe(200);
    at(31);
    expect((await me(active)).status).toBe(401);
    expect(await runDb(Effect.flatMap(WebSessionService, (sessions) => sessions.purgeOnce()))).toBe(
      2,
    );

    const leaving = await signIn("leaving-browser@example.com");
    const out = await api("POST", "/auth/logout", undefined, leaving);
    expect(out.status).toBe(204);
    expect(out.cookies[0]).toMatch(/^gm_session=; Max-Age=0; Path=\//);
    expect((await me(leaving)).status).toBe(401);
  });

  it("lists signed-in browsers and signs others out only after a fresh confirmation", async () => {
    const first = await signIn("browsers@example.com");
    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    const second = await signIn("browsers@example.com");
    const user = await userByEmail("browsers@example.com");
    const third = await runDb(issueSession(user.id));
    const stranger = await signIn("stranger-browser@example.com");

    const listed = asRecord((await api("GET", "/auth/sessions", undefined, second)).body);
    const sessions = asArray(listed.sessions).map(asRecord);
    expect(sessions).toHaveLength(3);
    expect(sessions.filter((session) => session.current)).toHaveLength(1);
    const firstId = String(
      sessions.find((session) => !session.current && session.browser !== "Test browser")?.id,
    );

    currentState().clock.set(new Date(initialTime.getTime() + 12 * 60 * 1000));
    const unconfirmed = await api("DELETE", `/auth/sessions/${firstId}`, undefined, second);
    expect(unconfirmed.status).toBe(403);
    expect(unconfirmed.body).toMatchObject({
      detail: "Confirm it's you first.",
    });
    expect((await api("DELETE", `/auth/sessions/${firstId}`, undefined, stranger)).status).toBe(
      403,
    );

    await api("POST", "/auth/request-code", { email: "browsers@example.com" });
    const wrong = await api("POST", "/auth/confirm/code", { code: "000000" }, second);
    expect(wrong.status).toBe(401);
    expect((await api("POST", "/auth/confirm/code", { code: latestCode() }, second)).status).toBe(
      204,
    );
    expect((await api("DELETE", `/auth/sessions/${firstId}`, undefined, second)).status).toBe(204);
    expect((await api("GET", "/auth/me", undefined, first)).status).toBe(401);
    expect((await api("POST", "/auth/sessions/sign-out-others", undefined, second)).status).toBe(
      204,
    );
    expect((await api("GET", "/auth/me", undefined, third)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, stranger)).status).toBe(200);

    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, second)).body).raw_key,
      "raw key",
    );
    expect((await api("GET", "/auth/sessions", undefined, key)).status).toBe(403);

    const mine = asArray(
      asRecord((await api("GET", "/auth/sessions", undefined, second)).body).sessions,
    );
    const signedOut = await api(
      "DELETE",
      `/auth/sessions/${String(asRecord(mine[0]).id)}`,
      undefined,
      second,
    );
    expect(signedOut.status).toBe(204);
    expect(signedOut.cookies[0]).toMatch(/^gm_session=; Max-Age=0/);
    expect((await api("GET", "/auth/me", undefined, second)).status).toBe(401);
  });

  it("consumes a code once under contended HTTP requests", async () => {
    const email = "concurrent@example.com";
    await api("POST", "/auth/request-code", { email });
    const code = latestCode();
    const responses = await raceCredential(() => api("POST", "/auth/verify-code", { email, code }));
    expect(responses.map((response) => response.status).sort()).toEqual([204, 401]);
    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webSessions));
      }),
    );
    expect(remaining).toHaveLength(1);
  });

  it("authenticates protected routes with browser sessions and bearer API keys, refusing cross-site and missing credentials", async () => {
    const pair = await signIn("protected@example.com");

    const missing = await api("GET", "/auth/api-keys");
    expect(missing.status).toBe(401);
    expect(missing.body).toMatchObject({ detail: "Invalid credentials" });

    const create = await api("POST", "/auth/api-keys", { label: "automation" }, pair);
    expect(create.status).toBe(201);
    const created = asRecord(create.body);
    const rawKey = asString(created.raw_key, "raw_key");
    expect(rawKey.startsWith("gm_")).toBe(true);

    const withApiKey = await api("GET", "/vaults", undefined, rawKey);
    expect(withApiKey.status).toBe(200);

    const deleted = await api(
      "DELETE",
      `/auth/api-keys/${asString(created.id, "api key id")}`,
      undefined,
      pair,
    );
    expect(deleted.status).toBe(204);

    const withRevokedApiKey = await api("GET", "/vaults", undefined, rawKey);
    expect(withRevokedApiKey.status).toBe(401);
    expect(withRevokedApiKey.body).toMatchObject({ detail: "Invalid credentials" });

    const refusal = { detail: "This request didn't come from Great Minds, so it was refused." };
    for (const extra of [
      { origin: "https://elsewhere.example" },
      { "sec-fetch-site": "cross-site" },
    ] as Record<string, string>[]) {
      const crossSite = await api("POST", "/auth/api-keys", { label: "x" }, pair, extra);
      expect(crossSite.status).toBe(403);
      expect(crossSite.body).toMatchObject(refusal);
    }
    const sameOrigin = await api("POST", "/auth/api-keys", { label: "y" }, pair, {
      "sec-fetch-site": "same-origin",
      origin: "http://localhost:5173",
    });
    expect(sameOrigin.status).toBe(201);
    expect(
      (await api("GET", "/auth/api-keys", undefined, pair, { origin: "https://x.example" })).status,
    ).toBe(200);

    await api("POST", "/auth/request-code", { email: "forced@example.com" });
    const forced = await api(
      "POST",
      "/auth/verify-code",
      { email: "forced@example.com", code: latestCode() },
      undefined,
      { origin: "https://elsewhere.example" },
    );
    expect(forced.status).toBe(403);
    expect(forced.cookies).toEqual([]);
  });

  it("rejects a malformed verify-code body", async () => {
    const malformedVerify = await api("POST", "/auth/verify-code", {
      email: "malformed@example.com",
    });
    expect(malformedVerify.status).toBe(422);
    expect(malformedVerify.body).toMatchObject({ detail: "Invalid request body" });
  });

  it("answers CORS preflight and echoes an allowed origin, rejecting others", async () => {
    const base = currentState().started.url;
    const allowed = "http://localhost:5173";

    const preflight = await fetch(`${base}/v1/auth/request-code`, {
      method: "OPTIONS",
      headers: {
        origin: allowed,
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type,authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(allowed);
    expect(preflight.headers.get("access-control-allow-headers")?.toLowerCase()).toContain(
      "authorization",
    );

    const actual = await fetch(`${base}/v1/auth/request-code`, {
      method: "POST",
      headers: { origin: allowed, "content-type": "application/json" },
      body: JSON.stringify({ email: "cors@example.com" }),
    });
    expect(actual.headers.get("access-control-allow-origin")).toBe(allowed);

    // A disallowed origin must never be echoed back as allowed. With a single
    // configured origin the middleware emits that origin statically, so the
    // browser-enforced boundary is "the response never grants the evil origin
    // itself" rather than "no header at all".
    const rejected = await fetch(`${base}/v1/auth/request-code`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.com", "access-control-request-method": "POST" },
    });
    expect(rejected.headers.get("access-control-allow-origin")).not.toBe(
      "https://evil.example.com",
    );
  });

  it("creates discoverable passkey options, persists two-minute single-use challenges, and enforces auth", async () => {
    const unauthenticatedRegistration = await api("POST", "/auth/passkeys/register-options");
    expect(unauthenticatedRegistration.status).toBe(401);

    const pair = await signIn("passkey-options@example.com");
    const user = await userByEmail("passkey-options@example.com");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(webauthnChallenges).values({
              challenge: "expired-challenge",
              kind: "authentication",
              userId: null,
              expiresAt: new Date(initialTime.getTime() - 1),
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    const authentication = await api("POST", "/auth/passkeys/options");
    expect(authentication.status).toBe(200);
    const authenticationOptions = asRecord(authentication.body);
    const authenticationChallenge = asString(
      authenticationOptions.challenge,
      "authentication challenge",
    );
    expect(authenticationOptions.rpId).toBe("localhost");
    expect(authenticationOptions.allowCredentials).toEqual([]);
    expect(authenticationOptions.userVerification).toBe("required");

    const registration = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    expect(registration.status).toBe(200);
    const registrationOptions = asRecord(registration.body);
    const registrationChallenge = asString(registrationOptions.challenge, "registration challenge");
    expect(asRecord(registrationOptions.rp)).toEqual({
      id: "localhost",
      name: "Great Minds",
    });
    expect(asRecord(registrationOptions.user).name).toBe("passkey-options@example.com");
    expect(registrationOptions.excludeCredentials).toEqual([]);
    expect(asRecord(registrationOptions.authenticatorSelection)).toMatchObject({
      residentKey: "required",
      userVerification: "required",
    });
    const unauthenticatedRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(registrationChallenge),
    );
    expect(unauthenticatedRegister.status).toBe(401);

    const challenges = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) => d.select().from(webauthnChallenges))
          .pipe(Effect.orDie);
      }),
    );
    expect(challenges).toHaveLength(2);
    expect(challenges).not.toContainEqual(
      expect.objectContaining({ challenge: "expired-challenge" }),
    );
    expect(challenges).toContainEqual(
      expect.objectContaining({
        challenge: authenticationChallenge,
        kind: "authentication",
        userId: null,
        expiresAt: new Date(initialTime.getTime() + 2 * 60 * 1000),
      }),
    );
    expect(challenges).toContainEqual(
      expect.objectContaining({
        challenge: registrationChallenge,
        kind: "registration",
        userId: user.id,
        expiresAt: new Date(initialTime.getTime() + 2 * 60 * 1000),
      }),
    );

    const unauthenticatedList = await api("GET", "/auth/passkeys");
    expect(unauthenticatedList.status).toBe(401);
    const unauthenticatedDelete = await api("DELETE", `/auth/passkeys/${randomUUID()}`);
    expect(unauthenticatedDelete.status).toBe(401);
  });

  it("requires session credentials at both passkey enrollment boundaries without consuming the challenge", async () => {
    const pair = await signIn("passkey-key-boundary@example.com");
    const created = await api("POST", "/auth/api-keys", { label: "automation" }, pair);
    const key = asString(asRecord(created.body).raw_key, "raw_key");
    const options = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    const challenge = asString(asRecord(options.body).challenge, "challenge");
    const before = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webauthnChallenges));
      }),
    );
    const deniedOptions = await api("POST", "/auth/passkeys/register-options", undefined, key);
    const deniedRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(challenge),
      key,
    );
    expect([deniedOptions.status, deniedRegister.status]).toEqual([403, 403]);
    const after = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(webauthnChallenges));
      }),
    );
    expect(after).toEqual(before);
    const sessionRegister = await api(
      "POST",
      "/auth/passkeys/register",
      failedRegistration(challenge),
      pair,
    );
    expect(sessionRegister.status).toBe(422);
    expect(sessionRegister.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });
  });

  it("consumes registration challenges once even when cryptographic verification fails", async () => {
    const pair = await signIn("passkey-register-failure@example.com");
    const options = await api("POST", "/auth/passkeys/register-options", undefined, pair);
    const challenge = asString(asRecord(options.body).challenge, "registration challenge");
    const response = failedRegistration(challenge);

    const first = await api("POST", "/auth/passkeys/register", response, pair);
    expect(first.status).toBe(422);
    expect(first.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });
    expect(JSON.stringify(first.body)).not.toContain(challenge);

    const second = await api("POST", "/auth/passkeys/register", response, pair);
    expect(second.status).toBe(422);
    expect(second.body).toMatchObject({
      detail: "Passkey registration could not be verified",
    });

    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) =>
            d.select().from(webauthnChallenges).where(eq(webauthnChallenges.challenge, challenge)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(remaining).toEqual([]);
  });

  it("returns the same sanitized 401 for unknown passkeys and reused authentication challenges", async () => {
    const options = await api("POST", "/auth/passkeys/options");
    const challenge = asString(asRecord(options.body).challenge, "authentication challenge");
    const response = failedAuthentication(challenge);

    const first = await api("POST", "/auth/passkeys/verify", response);
    expect(first.status).toBe(401);
    expect(first.body).toMatchObject({ detail: "Passkey authentication failed" });
    expect(JSON.stringify(first.body)).not.toContain(challenge);

    const second = await api("POST", "/auth/passkeys/verify", response);
    expect(second.status).toBe(401);
    expect(second.body).toMatchObject({ detail: "Passkey authentication failed" });
  });

  it("lists only safe passkey metadata and restricts deletion to the owner", async () => {
    const ownerPair = await signIn("passkey-owner@example.com");
    const otherPair = await signIn("passkey-other@example.com");
    const owner = await userByEmail("passkey-owner@example.com");
    const other = await userByEmail("passkey-other@example.com");
    const ownerCredentialId = uuid(randomUUID());
    const otherCredentialId = uuid(randomUUID());
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(webauthnCredentials).values([
              {
                id: ownerCredentialId,
                userId: owner.id,
                credentialId: "b3duZXItY3JlZGVudGlhbA",
                publicKey: "AQID",
                signCount: 3,
                transports: ["internal", "hybrid"],
                name: "Owner laptop",
                createdAt: new Date("2026-07-01T09:00:00.000Z"),
                lastUsedAt: new Date("2026-07-08T10:00:00.000Z"),
              },
              {
                id: otherCredentialId,
                userId: other.id,
                credentialId: "b3RoZXItY3JlZGVudGlhbA",
                publicKey: "BAUG",
                signCount: 0,
                transports: ["usb"],
                name: "Other key",
                createdAt: new Date("2026-07-02T09:00:00.000Z"),
                lastUsedAt: null,
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const listed = await api("GET", "/auth/passkeys", undefined, ownerPair);
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([
      {
        id: ownerCredentialId,
        name: "Owner laptop",
        created_at: "2026-07-01T09:00:00.000Z",
        last_used_at: "2026-07-08T10:00:00.000Z",
        transports: ["internal", "hybrid"],
      },
    ]);
    expect(JSON.stringify(listed.body)).not.toContain("public");
    expect(JSON.stringify(listed.body)).not.toContain("credential_id");
    expect(JSON.stringify(listed.body)).not.toContain("sign_count");

    const deleteOther = await api(
      "DELETE",
      `/auth/passkeys/${otherCredentialId}`,
      undefined,
      ownerPair,
    );
    expect(deleteOther.status).toBe(404);
    expect(deleteOther.body).toMatchObject({ detail: "Passkey not found" });

    const otherStillListed = await api("GET", "/auth/passkeys", undefined, otherPair);
    expect(asArray(otherStillListed.body)).toHaveLength(1);

    const deleteOwn = await api(
      "DELETE",
      `/auth/passkeys/${ownerCredentialId}`,
      undefined,
      ownerPair,
    );
    expect(deleteOwn.status).toBe(204);
    expect(deleteOwn.text).toBe("");

    const afterDelete = await api("GET", "/auth/passkeys", undefined, ownerPair);
    expect(afterDelete.body).toEqual([]);
  });

  it("creates a user and a working API key on the server without email", async () => {
    currentState().mailer.settings.configured = false;
    const email = Schema.decodeUnknownSync(Email)("Headless@Example.com");
    const key = await runDb(
      Effect.flatMap(AuthService, (auth) =>
        Effect.flatMap(auth.ensureUser(email), (userId) => auth.createApiKey(userId, "server")),
      ),
    );
    expect(currentState().mailer.sent).toHaveLength(0);
    const vaults = await api("GET", "/vaults", undefined, key.raw_key);
    expect(vaults.status).toBe(200);
    expect(asArray(asRecord(vaults.body).items)).toHaveLength(1);

    const user = await userByEmail("headless@example.com");
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.account.write((d) =>
          d.update(users).set({ deletedAt: initialTime }).where(eq(users.id, user.id)),
        ),
      ),
    );
    const refused = await runDb(
      Effect.flip(Effect.flatMap(AuthService, (auth) => auth.ensureUser(email))),
    );
    expect(refused._tag).toBe("Unauthorized");
  });

  const browser = () => {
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
  const form = (url: string, fields: Record<string, string>) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    }).then(async (response) => ({
      status: response.status,
      body: asRecord(await response.json()),
    }));

  it("signs the command line in with the device flow, approved in the browser", async () => {
    const base = currentState().started.url;
    const oauth = `${base}/v1/oauth`;
    const pair = await signIn("cli@example.com");
    const asUser = authHeaders(pair);
    const start = (computer: string) =>
      form(`${oauth}/device/auth`, { client_id: "gm-cli", scope: "read ask change", computer });
    const poll = (deviceCode: string) =>
      form(`${oauth}/token`, {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: "gm-cli",
      });

    const started = (await start("devbox")).body;
    const userCode = String(started.user_code);
    expect(userCode).toMatch(/^[B-DF-HJ-NP-TV-XZ]{4}-[B-DF-HJ-NP-TV-XZ]{4}$/);
    const link = new URL(String(started.verification_uri_complete));
    expect(`${link.pathname}${link.search}`).toBe(`/v1/oauth/device?user_code=${userCode}`);
    expect((await poll(String(started.device_code))).body.error).toBe("authorization_pending");

    const tab = browser();
    const entered = await tab.go(`${oauth}/device?user_code=${userCode}`);
    const confirm = await tab.submit(`${oauth}/device`, entered);
    const handoff = await tab.submit(`${oauth}/device`, confirm);
    const uid =
      /\/v1\/auth\/oauth\/([^/?]+)/.exec(handoff.headers.get("location") ?? "")?.[1] ?? "";
    expect(uid).not.toBe("");
    const described = await tab.go(`${base}/v1/auth/oauth/${uid}/request`, { headers: asUser });
    expect(await described.json()).toEqual({
      client_name: "Great Minds CLI",
      redirect_host: null,
      user_code: userCode,
      computer: "devbox",
      can_ask: true,
      can_change: true,
    });
    const decided = await tab.go(`${base}/v1/auth/oauth/${uid}/decision`, {
      method: "POST",
      headers: { ...asUser, "content-type": "application/json" },
      body: JSON.stringify({ approve: true }),
    });
    const finished = await tab.go(String(asRecord(await decided.json()).redirect_to));
    expect(finished.headers.get("location")).toBe("http://localhost:5173/cli?status=approved");

    const granted = await poll(String(started.device_code));
    expect(granted.status).toBe(200);
    const access = String(granted.body.access_token);
    const me = await api("GET", "/auth/me", undefined, access);
    expect(me.body).toMatchObject({ email: "cli@example.com", key: null });
    expect((await api("GET", "/vaults", undefined, access)).status).toBe(200);
    expect((await api("POST", "/auth/api-keys", { label: "x" }, access)).body).toMatchObject({
      detail:
        "Apps signed in with OAuth can't do this. Sign in to Great Minds in a browser instead.",
    });
    const mcp = await openMcp(base, access);
    expect(asRecord((await mcp.call("list_vaults", {})).result).isError).toBeFalsy();
    const connected = await api("GET", "/auth/connections", undefined, pair);
    expect(asArray(connected.body)).toEqual([
      expect.objectContaining({
        client_name: "Great Minds CLI",
        computer: "devbox",
        can_ask: true,
        can_change: true,
        last_used_at: expect.any(String),
      }),
    ]);
    expect((await api("GET", "/auth/connections", undefined, access)).status).toBe(403);

    const renewed = await form(`${oauth}/token`, {
      grant_type: "refresh_token",
      refresh_token: String(granted.body.refresh_token),
      client_id: "gm-cli",
    });
    expect(renewed.status).toBe(200);
    expect(renewed.body.refresh_token).not.toBe(granted.body.refresh_token);
    const replayed = await form(`${oauth}/token`, {
      grant_type: "refresh_token",
      refresh_token: String(granted.body.refresh_token),
      client_id: "gm-cli",
    });
    expect(replayed.body.error).toBe("invalid_grant");
    expect((await poll(String(started.device_code))).body.error).toBe("invalid_grant");
    expect((await api("GET", "/vaults", undefined, String(renewed.body.access_token))).status).toBe(
      401,
    );
    expect((await api("GET", "/auth/connections", undefined, pair)).body).toEqual([]);

    const declined = (await start("laptop")).body;
    const other = browser();
    const entered2 = await other.go(`${oauth}/device?user_code=${String(declined.user_code)}`);
    const handoff2 = await other.submit(
      `${oauth}/device`,
      await other.submit(`${oauth}/device`, entered2),
    );
    const uid2 =
      /\/v1\/auth\/oauth\/([^/?]+)/.exec(handoff2.headers.get("location") ?? "")?.[1] ?? "";
    const refused = await other.go(`${base}/v1/auth/oauth/${uid2}/decision`, {
      method: "POST",
      headers: { ...asUser, "content-type": "application/json" },
      body: JSON.stringify({ approve: false }),
    });
    const cancelled = await other.go(String(asRecord(await refused.json()).redirect_to));
    expect(cancelled.headers.get("location")).toBe("http://localhost:5173/cli?status=cancelled");
    expect((await poll(String(declined.device_code))).body.error).toBe("access_denied");

    const third = browser();
    const unknown = await third.go(`${oauth}/device?user_code=BBBB-BBBB`);
    const missing = await third.submit(`${oauth}/device`, unknown);
    expect(missing.headers.get("location")).toBe(
      "http://localhost:5173/cli?status=error&reason=not_found",
    );
  });

  it("signs an MCP client in with OAuth, approved in the browser that started it", async () => {
    const base = currentState().started.url;
    const pair = await signIn("agent-owner@example.com");
    const unsigned = await fetch(`${base}/v1/mcp`, { method: "POST" });
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/v1/mcp"',
    );
    const resource = asRecord(
      await (await fetch(`${base}/.well-known/oauth-protected-resource/v1/mcp`)).json(),
    );
    expect(resource).toMatchObject({
      resource: "http://localhost:5173/v1/mcp",
      authorization_servers: ["http://localhost:5173/v1/oauth"],
    });
    const metadata = asRecord(
      await (await fetch(`${base}/.well-known/oauth-authorization-server/v1/oauth`)).json(),
    );
    expect(metadata.issuer).toBe("http://localhost:5173/v1/oauth");
    expect(metadata.code_challenge_methods_supported).toContain("S256");

    const callback = "http://127.0.0.1:18999/callback";
    const registered = asRecord(
      await (
        await fetch(String(metadata.registration_endpoint), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_name: "Test agent",
            redirect_uris: [callback],
            grant_types: ["authorization_code", "refresh_token"],
            token_endpoint_auth_method: "none",
          }),
        })
      ).json(),
    );
    const clientId = String(registered.client_id);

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
    const verifier = randomUUID() + randomUUID();
    const challenge = Buffer.from(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
    ).toString("base64url");
    const authorize = new URL(String(metadata.authorization_endpoint));
    for (const [name, value] of Object.entries({
      client_id: clientId,
      response_type: "code",
      redirect_uri: callback,
      scope: "read ask",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: "http://localhost:5173/v1/mcp",
      state: "s1",
    }))
      authorize.searchParams.set(name, value);
    const started = await go(authorize.href);
    const uid =
      /\/v1\/auth\/oauth\/([^/?]+)/.exec(started.headers.get("location") ?? "")?.[1] ?? "";
    const page = await go(`${base}/v1/auth/oauth/${uid}`);
    expect(page.headers.get("location")).toBe(`http://localhost:5173/oauth?uid=${uid}`);

    const asUser = authHeaders(pair);
    const elsewhere = await fetch(`${base}/v1/auth/oauth/${uid}/request`, { headers: asUser });
    expect(elsewhere.status).toBe(404);
    const described = await go(`${base}/v1/auth/oauth/${uid}/request`, { headers: asUser });
    expect(await described.json()).toEqual({
      client_name: "Test agent",
      redirect_host: "127.0.0.1:18999",
      user_code: null,
      computer: null,
      can_ask: true,
      can_change: false,
    });
    const decided = await go(`${base}/v1/auth/oauth/${uid}/decision`, {
      method: "POST",
      headers: { ...asUser, "content-type": "application/json" },
      body: JSON.stringify({ approve: true }),
    });
    const resumed = await go(String(asRecord(await decided.json()).redirect_to));
    const returned = new URL(resumed.headers.get("location") ?? "");
    expect(`${returned.origin}${returned.pathname}`).toBe(callback);
    expect(returned.searchParams.get("state")).toBe("s1");

    const tokens = asRecord(
      await (
        await fetch(String(metadata.token_endpoint), {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: clientId,
            code: returned.searchParams.get("code") ?? "",
            redirect_uri: callback,
            code_verifier: verifier,
          }),
        })
      ).json(),
    );
    const accessToken = String(tokens.access_token);
    expect(typeof tokens.refresh_token).toBe("string");
    const mcp = await openMcp(base, accessToken);
    const vaults = await mcp.call("list_vaults", {});
    expect(asRecord(vaults.result).isError).toBeFalsy();
    expect(JSON.stringify(vaults.result)).toContain("agent-owner@example.com");
    const vaultId = String(
      asArray(asRecord((await api("GET", "/vaults", undefined, pair)).body).items).map(asRecord)[0]
        ?.id,
    );
    expect((await mcp.call("start_update", { vault_id: vaultId })).error).toMatchObject({
      code: -32003,
      message: "This app's sign-in can't add documents or make changes.",
    });
    expect((await api("GET", "/vaults", undefined, accessToken)).status).toBe(401);

    const listed = asArray((await api("GET", "/auth/connections", undefined, pair)).body).map(
      asRecord,
    );
    expect(listed).toEqual([
      expect.objectContaining({
        client_name: "Test agent",
        computer: null,
        can_ask: true,
        can_change: false,
      }),
    ]);
    const grantId = String(listed[0]?.grant_id);
    const stranger = await signIn("stranger@example.com");
    expect((await api("DELETE", `/auth/connections/${grantId}`, undefined, stranger)).status).toBe(
      404,
    );
    expect((await api("DELETE", `/auth/connections/${grantId}`, undefined, pair)).status).toBe(204);
    expect((await api("GET", "/auth/connections", undefined, pair)).body).toEqual([]);
    await expect(mcp.call("list_vaults", {})).rejects.toThrow("MCP HTTP 401");
  });

  it("lets only sponsored accounts use the server's models", async () => {
    const pair = await signIn("unsponsored@example.com");
    const vaultList = asRecord((await api("GET", "/vaults", undefined, pair)).body);
    const home = asString(asRecord(asArray(vaultList.items)[0]).id, "vault id");
    const refusal =
      "This account isn't sponsored to use this server's models. Ask the person who runs this Great Minds server to sponsor it.";

    expect((await api("GET", `/vaults/${home}`, undefined, pair)).status).toBe(200);
    expect((await api("GET", "/auth/me", undefined, pair)).body).toMatchObject({
      email: "unsponsored@example.com",
      can_use_models: false,
      key: null,
    });
    const search = await api("GET", `/vaults/${home}/search?q=%20`, undefined, pair);
    expect(search.status).toBe(403);
    expect(search.body).toMatchObject({ detail: refusal });
    const update = await api("POST", `/vaults/${home}/compile`, { job_id: randomUUID() }, pair);
    expect(update.status).toBe(403);
    expect(update.body).toMatchObject({ detail: refusal });
    const fullKey = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "agent" }, pair)).body).raw_key,
      "full key",
    );
    const mcp = await openMcp(currentState().started.url, fullKey);
    for (const name of ["start_update", "retry_reply", "promote_answer"])
      expect(
        (
          await mcp.call(name, {
            vault_id: home,
            reply_id: home,
            next_reply_id: randomUUID(),
            session_id: home,
            exchange_id: home,
          })
        ).error,
      ).toMatchObject({ code: -32003 });

    const user = await userByEmail("unsponsored@example.com");
    await runDb(Effect.flatMap(AuthService, (auth) => auth.setSponsored(user.id, true)));
    const unavailable = await api(
      "POST",
      `/vaults/${home}/compile`,
      { job_id: randomUUID() },
      pair,
    );
    expect(unavailable.status).toBe(503);
    expect(asRecord((await mcp.call("start_update", { vault_id: home })).result)).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: expect.stringContaining(
            asString(asRecord(unavailable.body).detail, "configuration error"),
          ),
        },
      ],
    });
    const sponsored = await api("GET", `/vaults/${home}/search?q=%20`, undefined, pair);
    expect(sponsored.status).toBe(200);
    expect(sponsored.body).toEqual([]);
    expect((await api("GET", "/auth/me", undefined, pair)).body).toMatchObject({
      can_use_models: true,
    });
    const keyed = asRecord(
      (
        await api(
          "POST",
          "/auth/api-keys",
          { label: "reader", vault_ids: [home], can_ask: false, can_change: false },
          pair,
        )
      ).body,
    );
    expect(
      (await api("GET", "/auth/me", undefined, asString(keyed.raw_key, "reader key"))).body,
    ).toMatchObject({
      can_use_models: true,
      key: { key_id: keyed.id, vault_ids: [home], can_ask: false, can_change: false },
    });
  });

  it("serves MCP at /v1/mcp to API keys, within each key's vaults and permissions", async () => {
    const pair = await signIn("mcp@example.com");
    const vaultList = asRecord((await api("GET", "/vaults", undefined, pair)).body);
    const home = asString(asRecord(asArray(vaultList.items)[0]).id, "vault id");
    const other = asString(
      asRecord((await api("POST", "/vaults", { name: "Other" }, pair)).body).id,
      "other vault id",
    );
    const readerKey = asString(
      asRecord(
        (
          await api(
            "POST",
            "/auth/api-keys",
            { label: "assistant", vault_ids: [home], can_ask: false, can_change: false },
            pair,
          )
        ).body,
      ).raw_key,
      "reader key",
    );

    const post = (body: unknown, headers: Record<string, string>) =>
      fetch(`${currentState().started.url}/v1/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    expect((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {})).status).toBe(401);
    const foreign = await post(
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { authorization: `Bearer ${readerKey}`, origin: "https://elsewhere.example" },
    );
    expect(foreign.status).toBe(403);

    const auth = { authorization: `Bearer ${readerKey}` };
    const opened = await post(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "0" },
        },
      },
      auth,
    );
    expect(opened.status).toBe(200);
    const sessionId = opened.headers.get("mcp-session-id") ?? "";
    expect(asRecord((await messageOf(opened)).result).protocolVersion).toBe("2025-06-18");
    const session = { ...auth, "mcp-session-id": sessionId, "mcp-protocol-version": "2025-06-18" };
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, session);
    let nextId = 2;
    const call = async (name: string, args: Record<string, unknown>) =>
      messageOf(
        await post(
          { jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } },
          session,
        ),
      );

    const listed = asRecord(
      (await messageOf(await post({ jsonrpc: "2.0", id: nextId++, method: "tools/list" }, session)))
        .result,
    );
    const tools = asArray(listed.tools).map(asRecord);
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_vaults",
      "search_vault",
      "read_document",
      "read_chunks",
      "read_links",
      "list_articles",
      "query_sources",
      "list_sessions",
      "read_session",
      "list_conversations",
      "delete_conversation",
      "stop_reply",
      "retry_reply",
      "promote_answer",
      "list_jobs",
      "read_job",
      "start_update",
      "cancel_job",
      "retry_url_job",
      "ingest_url",
      "ingest_text",
      "list_references",
      "read_reference",
      "save_reference",
      "rename_reference",
      "delete_reference",
      "promote_reference",
      "read_source",
      "delete_source",
      "request_source_deletion",
      "list_proposals",
      "read_proposal",
      "create_proposal",
      "review_proposal",
      "submit_suggestion",
      "ask",
    ]);
    expect(tools.every((tool) => tool.outputSchema !== undefined)).toBe(true);

    const vaults = asRecord((await call("list_vaults", {})).result);
    expect(asRecord(vaults.structuredContent)).toEqual(
      (await api("GET", "/vaults", undefined, readerKey)).body,
    );
    const articles = asRecord((await call("list_articles", { vault_id: home })).result);
    expect(articles.isError).not.toBe(true);
    expect(asRecord(articles.structuredContent)).toEqual({
      items: [],
      pagination: { total: 0, limit: 50, offset: 0 },
    });

    const elsewhere = asRecord((await call("list_articles", { vault_id: other })).result);
    expect(elsewhere).toMatchObject({
      isError: true,
      content: [{ type: "text", text: expect.stringContaining("can't reach this vault") }],
    });
    for (const name of [
      "start_update",
      "cancel_job",
      "retry_url_job",
      "stop_reply",
      "retry_reply",
      "promote_answer",
    ])
      expect(
        (
          await call(name, {
            vault_id: home,
            job_id: home,
            next_job_id: other,
            reply_id: home,
            next_reply_id: other,
            session_id: home,
            exchange_id: other,
          })
        ).error,
      ).toMatchObject({ code: -32003 });
    const asked = await call("ask", { vault_id: home, question: "What is here?" });
    expect(asked.error).toMatchObject({
      code: -32003,
      message: "This API key can't ask questions.",
    });
  });

  it("limits an API key to its vaults, its permissions and its lifetime", async () => {
    const pair = await signIn("scoped@example.com");
    const vaultList = asRecord((await api("GET", "/vaults", undefined, pair)).body);
    const home = asString(asRecord(asArray(vaultList.items)[0]).id, "vault id");
    const other = asString(
      asRecord((await api("POST", "/vaults", { name: "Other" }, pair)).body).id,
      "other vault id",
    );
    const create = (body: Record<string, unknown>) =>
      api("POST", "/auth/api-keys", body, pair).then((response) => asRecord(response.body));

    const reader = await create({
      label: "reader",
      vault_ids: [home],
      can_ask: false,
      can_change: false,
    });
    expect(reader).toMatchObject({ vault_ids: [home], can_ask: false, can_change: false });
    const readerKey = asString(reader.raw_key, "reader key");
    const visible = asRecord((await api("GET", "/vaults", undefined, readerKey)).body);
    expect(asArray(visible.items).map((vault) => asRecord(vault).id)).toEqual([home]);
    expect((await api("GET", `/vaults/${home}`, undefined, readerKey)).status).toBe(200);
    const elsewhere = await api("GET", `/vaults/${other}`, undefined, readerKey);
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body).toMatchObject({ detail: "This API key can't reach this vault." });
    const update = await api(
      "POST",
      `/vaults/${home}/compile`,
      { job_id: randomUUID() },
      readerKey,
    );
    expect(update.status).toBe(403);
    expect(update.body).toMatchObject({
      detail: "This API key can't add documents or make changes.",
    });
    const newVault = await api("POST", "/vaults", { name: "Nope" }, readerKey);
    expect(newVault.status).toBe(403);
    const moreKeys = await api("POST", "/auth/api-keys", { label: "escalate" }, readerKey);
    expect(moreKeys.status).toBe(403);

    const otherKey = asString((await create({ label: "other" })).id, "other key id");
    const revokeOther = await api("DELETE", `/auth/api-keys/${otherKey}`, undefined, readerKey);
    expect(revokeOther.status).toBe(403);
    const revokeSelf = await api(
      "DELETE",
      `/auth/api-keys/${asString(reader.id, "reader id")}`,
      undefined,
      readerKey,
    );
    expect(revokeSelf.status).toBe(204);

    const shortLived = await create({
      label: "short",
      expires_at: new Date(initialTime.getTime() + 5 * 60 * 1000).toISOString(),
    });
    const shortKey = asString(shortLived.raw_key, "short key");
    expect((await api("GET", "/vaults", undefined, shortKey)).status).toBe(200);
    const listed = asArray((await api("GET", "/auth/api-keys", undefined, pair)).body);
    const used = listed.map(asRecord).find((key) => key.id === shortLived.id);
    expect(used?.last_used_at).toBe(initialTime.toISOString());
    currentState().clock.set(new Date(initialTime.getTime() + 6 * 60 * 1000));
    expect((await api("GET", "/vaults", undefined, shortKey)).status).toBe(401);
  });

  it("creates, lists, and revokes API keys with ownership checks", async () => {
    const ownerPair = await signIn("keys@example.com");
    const otherPair = await signIn("other-keys@example.com");

    const firstCreate = await api("POST", "/auth/api-keys", { label: "first" }, ownerPair);
    expect(firstCreate.status).toBe(201);
    const firstKey = asRecord(firstCreate.body);
    const firstKeyId = uuid(firstKey.id);
    expect(asString(firstKey.raw_key, "first raw key").startsWith("gm_")).toBe(true);

    const secondCreate = await api("POST", "/auth/api-keys", { label: "second" }, ownerPair);
    expect(secondCreate.status).toBe(201);
    const secondKey = asRecord(secondCreate.body);
    const secondKeyId = asString(secondKey.id, "second id");

    const otherCreate = await api("POST", "/auth/api-keys", { label: "other" }, otherPair);
    expect(otherCreate.status).toBe(201);
    const otherKeyId = asString(asRecord(otherCreate.body).id, "other id");

    const notOwned = await api("DELETE", `/auth/api-keys/${otherKeyId}`, undefined, ownerPair);
    expect(notOwned.status).toBe(404);
    expect(notOwned.body).toMatchObject({ detail: "API key not found" });

    const malformed = await api("DELETE", "/auth/api-keys/not-a-uuid", undefined, ownerPair);
    expect(malformed.status).toBe(422);
    expect(malformed.body).toMatchObject({ detail: "Invalid path parameter" });

    const deleted = await api("DELETE", `/auth/api-keys/${firstKeyId}`, undefined, ownerPair);
    expect(deleted.status).toBe(204);

    const listed = await api("GET", "/auth/api-keys", undefined, ownerPair);
    expect(listed.status).toBe(200);
    const keys = asArray(listed.body).map(asRecord);
    expect(keys).toHaveLength(2);
    expect(keys.map((key) => key.label)).toEqual(["second", "first"]);
    expect(keys.map((key) => key.id)).toEqual([secondKeyId, firstKeyId]);
    const newestKey = firstRow(keys, "newest listed key");
    const olderKey = keys[1];
    if (olderKey === undefined) {
      throw new Error("expected older listed key");
    }
    expect(newestKey.raw_key).toBeUndefined();
    expect(olderKey.raw_key).toBeUndefined();
    expect(newestKey.revoked).toBe(false);
    expect(olderKey.revoked).toBe(true);

    const keyRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) =>
            d
              .select()
              .from(apiKeys)
              .where(
                and(
                  eq(apiKeys.id, firstKeyId),
                  ne(apiKeys.keyHash, asString(firstKey.raw_key, "raw key")),
                ),
              ),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(keyRows).toHaveLength(1);
  });

  it("deletes the caller account, owned vault rows, and only that user's memberships", async () => {
    const ownerPair = await signIn("delete-me@example.com");
    await signIn("survivor@example.com");

    const deleteUser = await userByEmail("delete-me@example.com");
    const survivor = await userByEmail("survivor@example.com");
    const deleteUserVault = firstRow(await ownedVaults(deleteUser.id), "owned vault");
    const survivorVault = firstRow(await ownedVaults(survivor.id), "survivor vault");

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(survivorVault.id)
          .write((d) =>
            d.insert(vaultMemberships).values({
              id: uuid(randomUUID()),
              vaultId: survivorVault.id,
              userId: deleteUser.id,
              role: "VIEWER",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    const invalidConfirm = await api("DELETE", "/auth/me", { confirm: "delete" }, ownerPair);
    expect(invalidConfirm.status).toBe(422);
    expect(invalidConfirm.body).toMatchObject({ detail: "Invalid request body" });

    const deleted = await api("DELETE", "/auth/me", { confirm: "DELETE" }, ownerPair);
    expect(deleted.status).toBe(204);

    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const deletedUsers = yield* db.account
          .query((d) => d.select().from(users).where(eq(users.id, deleteUser.id)))
          .pipe(Effect.orDie);
        const deletedVaults = yield* db
          .vault(deleteUserVault.id)
          .query((d) => d.select().from(vaults).where(eq(vaults.id, deleteUserVault.id)))
          .pipe(Effect.orDie);
        const survivorVaults = yield* db
          .vault(survivorVault.id)
          .query((d) => d.select().from(vaults).where(eq(vaults.id, survivorVault.id)))
          .pipe(Effect.orDie);
        const deletedMemberships = yield* db
          .vault(survivorVault.id)
          .query((d) =>
            d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, deleteUser.id)),
          )
          .pipe(Effect.orDie);
        return {
          deletedUsers,
          deletedVaults,
          survivorVaults,
          deletedMemberships,
        };
      }),
    );

    expect(remaining.deletedUsers).toHaveLength(0);
    expect(remaining.deletedVaults).toHaveLength(0);
    expect(remaining.survivorVaults).toHaveLength(1);
    expect(remaining.deletedMemberships).toHaveLength(0);
  });

  it("removes a deleted account's proposals and URL requests from other people's vault files", async () => {
    const ownerPair = await signIn("leaving@example.com");
    await signIn("staying@example.com");
    const leaving = await userByEmail("leaving@example.com");
    const staying = await userByEmail("staying@example.com");
    const stayingVault = firstRow(await ownedVaults(staying.id), "staying vault");
    const runId = uuid(randomUUID());

    await runDb(
      Effect.gen(function* () {
        const db = (yield* testDb).vault(stayingVault.id);
        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.insert(vaultMemberships).values({
              id: uuid(randomUUID()),
              vaultId: stayingVault.id,
              userId: leaving.id,
              role: "EDITOR",
            });
            yield* tx.insert(sourceProposals).values({
              id: uuid(randomUUID()),
              vaultId: stayingVault.id,
              userId: leaving.id,
              status: "PENDING",
              contentType: "user_suggestion",
              destPath: "raw/docs/suggested.md",
              sourceId: uuid(randomUUID()),
            });
            yield* tx.insert(pipelineRuns).values({
              id: runId,
              vaultId: stayingVault.id,
              trigger: "url",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            });
            yield* tx.insert(urlIngestRequests).values({
              id: runId,
              createdBy: leaving.id,
              canonicalUrl: "https://example.com/article",
            });
          }),
        );
      }).pipe(Effect.orDie),
    );

    expect((await api("DELETE", "/auth/me", { confirm: "DELETE" }, ownerPair)).status).toBe(204);

    const left = await runDb(
      Effect.gen(function* () {
        const db = (yield* testDb).vault(stayingVault.id);
        return {
          memberships: yield* db.query((d) =>
            d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, leaving.id)),
          ),
          proposals: yield* db.query((d) =>
            d.select().from(sourceProposals).where(eq(sourceProposals.userId, leaving.id)),
          ),
          requests: yield* db.query((d) =>
            d.select().from(urlIngestRequests).where(eq(urlIngestRequests.createdBy, leaving.id)),
          ),
          vault: yield* db.query((d) =>
            d.select().from(vaults).where(eq(vaults.id, stayingVault.id)),
          ),
        };
      }).pipe(Effect.orDie),
    );
    expect(left.memberships).toHaveLength(0);
    expect(left.proposals).toHaveLength(0);
    expect(left.requests).toHaveLength(0);
    expect(left.vault).toHaveLength(1);
  });

  it("finishes an account deletion that stopped right after marking the user", async () => {
    await signIn("interrupted@example.com");
    await signIn("bystander@example.com");
    const interrupted = await userByEmail("interrupted@example.com");
    const bystander = await userByEmail("bystander@example.com");
    const ownedVault = firstRow(await ownedVaults(interrupted.id), "owned vault");
    const bystanderVault = firstRow(await ownedVaults(bystander.id), "bystander vault");

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(bystanderVault.id).write((d) =>
          d.insert(vaultMemberships).values({
            id: uuid(randomUUID()),
            vaultId: bystanderVault.id,
            userId: interrupted.id,
            role: "VIEWER",
          }),
        );
        yield* db.account.write((d) =>
          d.update(users).set({ deletedAt: new Date() }).where(eq(users.id, interrupted.id)),
        );
      }).pipe(Effect.orDie),
    );

    await runDb(Effect.flatMap(VaultsService, (service) => service.reconcileDeletionsOnce()));

    const after = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const files = yield* VaultFiles;
        return {
          user: yield* db.account.query((d) =>
            d.select().from(users).where(eq(users.id, interrupted.id)),
          ),
          ownedFile: yield* files.find(ownedVault.id),
          memberships: yield* db
            .vault(bystanderVault.id)
            .query((d) =>
              d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, interrupted.id)),
            ),
          bystanderVaults: yield* ownedVaultsEffect(bystander.id),
        };
      }).pipe(Effect.orDie),
    );
    expect(after.user).toHaveLength(0);
    expect(Option.isNone(after.ownedFile)).toBe(true);
    expect(after.memberships).toHaveLength(0);
    expect(after.bystanderVaults).toHaveLength(1);
  });
});

describe("OIDC sign-in", () => {
  const clientId = "great-minds-test";
  const clientSecret = "oidc-test_secret.v2";
  let issuer: Awaited<ReturnType<typeof startOidcIssuer>>;

  beforeAll(async () => {
    issuer = await startOidcIssuer(clientId, clientSecret);
    state = await buildTestState((config) => ({
      ...config,
      signInMethods: new Set(["oidc"] as const),
      oidc: Option.some({
        issuer: new URL(issuer.issuer),
        clientId,
        clientSecret: Redacted.make(clientSecret),
        name: "Vanguard",
        scopes: ["member_profile:read"],
        recheck: Option.some({ url: new URL(`${issuer.issuer}/me`), seconds: 900 }),
      }),
    }));
  });

  beforeEach(async () => {
    currentState().clock.set(initialTime);
    issuer.authorizeRequests.length = 0;
    await resetDatabase();
  });

  afterAll(async () => {
    const current = state;
    state = undefined;
    if (current !== undefined) {
      await current.started.close();
      await rm(current.storageRoot, { recursive: true, force: true });
    }
    await issuer.close();
  });

  const cookieValue = (cookies: readonly string[], name: string) =>
    cookies
      .find((line) => line.startsWith(`${name}=`))
      ?.slice(name.length + 1)
      .split(";")[0];

  const viaOidc = async (person: IssuerPerson, query = "", credential?: string) => {
    issuer.signInAs(person);
    const base = currentState().started.url;
    const start = await fetch(`${base}/v1/auth/oidc/start${query}`, {
      redirect: "manual",
      headers: credential === undefined ? {} : authHeaders(credential),
    });
    expect(start.status).toBe(303);
    const pending = cookieValue(start.headers.getSetCookie(), "gm_oidc");
    const authorize = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
    const back = new URL(authorize.headers.get("location") ?? "");
    const callback = await fetch(`${base}${back.pathname}${back.search}`, {
      redirect: "manual",
      headers: pending === undefined ? {} : { cookie: `gm_oidc=${pending}` },
    });
    const session = cookieValue(callback.headers.getSetCookie(), "gm_session");
    return {
      status: callback.status,
      location: callback.headers.get("location") ?? "",
      session: session === undefined || session === "" ? undefined : sessionCredential(session),
    };
  };

  const makeAdmin = async (email: string) => {
    const userId = await runDb(
      Effect.gen(function* () {
        const auth = yield* AuthService;
        const id = yield* auth.ensureUser(Schema.decodeUnknownSync(Email)(email));
        yield* auth.setAdmin(id, true);
        return id;
      }),
    );
    const signedIn = await viaOidc({ sub: "admin-sub", email, name: "Admin" });
    expect(signedIn.session).toBeDefined();
    return { userId, session: signedIn.session! };
  };

  it("offers only the configured provider and refuses email codes and passkeys", async () => {
    expect((await api("GET", "/auth/methods")).body).toEqual({
      codes: false,
      email: false,
      passkey: false,
      oidc: { name: "Vanguard" },
    });
    expect((await api("POST", "/auth/request-code", { email: "a@example.com" })).status).toBe(503);
    expect(
      (await api("POST", "/auth/verify-code", { email: "a@example.com", code: "123456" })).status,
    ).toBe(403);
  });

  it("matches an existing account by verified email and keeps its id", async () => {
    const existing = await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("member@example.com")),
      ),
    );
    const signedIn = await viaOidc({ sub: "member-sub", email: "Member@Example.com" });
    expect(signedIn.location).toBe("http://localhost:5173/");
    const me = asRecord((await api("GET", "/auth/me", undefined, signedIn.session)).body);
    expect(me.user_id).toBe(existing);
    expect(me.admin).toBe(false);

    const again = await viaOidc({ sub: "member-sub", email: "renamed@example.com" });
    expect(asRecord((await api("GET", "/auth/me", undefined, again.session)).body).user_id).toBe(
      existing,
    );
  });

  it("holds unknown people and unverified emails until an admin grants them", async () => {
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("victim@example.com")),
      ),
    );
    const admin = await makeAdmin("admin@example.com");

    const spoof = await viaOidc({
      sub: "spoof-sub",
      email: "victim@example.com",
      emailVerified: false,
      name: "Not Victim",
    });
    expect(spoof.location).toBe("http://localhost:5173/login?access=pending");
    expect(spoof.session).toBeUndefined();

    const stranger = await viaOidc({
      sub: "new-sub",
      email: "new@example.com",
      name: "New Person",
    });
    expect(stranger.location).toBe("http://localhost:5173/login?access=pending");

    const plain = await signInAsPlainUser("plain@example.com");
    expect((await api("GET", "/auth/access", undefined, plain)).status).toBe(403);

    const listed = asArray((await api("GET", "/auth/access", undefined, admin.session)).body).map(
      asRecord,
    );
    expect(listed.slice(0, 2).map((entry) => entry.access)).toEqual(["pending", "pending"]);
    expect(
      listed
        .map((entry) => [entry.name, entry.access])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0]))),
    ).toEqual([
      ["Admin", "granted"],
      ["New Person", "pending"],
      ["Not Victim", "pending"],
      ["plain", "granted"],
    ]);
    expect(listed.find((entry) => entry.name === "Not Victim")?.email).toBeNull();

    const person = String(listed.find((entry) => entry.name === "New Person")?.id);
    expect(
      (await api("POST", `/auth/access/${person}`, { access: "granted" }, admin.session)).status,
    ).toBe(204);
    const granted = await viaOidc({ sub: "new-sub", email: "new@example.com", name: "New Person" });
    expect(granted.session).toBeDefined();
    expect(asRecord((await api("GET", "/auth/me", undefined, granted.session)).body).email).toBe(
      "new@example.com",
    );

    const self = String(listed.find((entry) => entry.name === "Admin")?.id);
    expect(
      (await api("POST", `/auth/access/${self}`, { access: "denied" }, admin.session)).status,
    ).toBe(403);
  });

  it("removing someone ends their sessions and keys and keeps them out", async () => {
    const admin = await makeAdmin("admin@example.com");
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("leaver@example.com")),
      ),
    );
    const leaver = await viaOidc({
      sub: "leaver-sub",
      email: "leaver@example.com",
      name: "Leaver",
    });
    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, leaver.session)).body)
        .raw_key,
      "raw key",
    );
    const entry = asArray((await api("GET", "/auth/access", undefined, admin.session)).body)
      .map(asRecord)
      .find((row) => row.name === "Leaver");
    expect(
      (await api("POST", `/auth/access/${String(entry?.id)}`, { access: "denied" }, admin.session))
        .status,
    ).toBe(204);
    expect((await api("GET", "/auth/me", undefined, leaver.session)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    const back = await viaOidc({ sub: "leaver-sub", email: "leaver@example.com" });
    expect(back.location).toBe("http://localhost:5173/login?access=denied");
    expect(back.session).toBeUndefined();
  });

  it("refuses a callback without its own pending sign-in", async () => {
    issuer.signInAs({ sub: "x", email: "x@example.com" });
    const base = currentState().started.url;
    const start = await fetch(`${base}/v1/auth/oidc/start`, { redirect: "manual" });
    const authorize = await fetch(start.headers.get("location") ?? "", { redirect: "manual" });
    const back = new URL(authorize.headers.get("location") ?? "");
    const callback = await fetch(`${base}${back.pathname}${back.search}`, { redirect: "manual" });
    expect(callback.headers.get("location")).toBe("http://localhost:5173/login?error=oidc");
    expect(cookieValue(callback.headers.getSetCookie(), "gm_session")).toBeUndefined();
  });

  it("confirms a browser by signing in again at the provider", async () => {
    const admin = await makeAdmin("admin@example.com");
    const other = await viaOidc({ sub: "admin-sub", email: "admin@example.com" });
    const sessions = asArray(
      asRecord((await api("GET", "/auth/sessions", undefined, admin.session)).body).sessions,
    ).map(asRecord);
    const otherId = String(sessions.find((session) => !session.current)?.id);

    currentState().clock.set(new Date(initialTime.getTime() + 12 * 60 * 1000));
    expect(
      (await api("DELETE", `/auth/sessions/${otherId}`, undefined, admin.session)).status,
    ).toBe(403);
    const confirmed = await viaOidc(
      { sub: "admin-sub", email: "admin@example.com" },
      "?confirm=1&next=/settings",
      admin.session,
    );
    expect(confirmed.location).toBe("http://localhost:5173/settings");
    expect(confirmed.session).toBeUndefined();
    const params = issuer.authorizeRequests.at(-1);
    expect(params?.get("prompt")).toBe("login");
    expect(params?.get("max_age")).toBe("0");
    expect(
      (await api("DELETE", `/auth/sessions/${otherId}`, undefined, admin.session)).status,
    ).toBe(204);
    expect((await api("GET", "/auth/me", undefined, other.session)).status).toBe(401);

    const wrongPerson = await viaOidc(
      { sub: "someone-else", email: "someone@example.com" },
      "?confirm=1",
      admin.session,
    );
    expect(wrongPerson.location).toBe("http://localhost:5173/login?access=pending");
  });

  it("ends access when the provider refuses the person later, but not when it is down", async () => {
    const admin = await makeAdmin("admin@example.com");
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)("member@example.com")),
      ),
    );
    const member = await viaOidc({ sub: "member-sub", email: "member@example.com", name: "M" });
    const key = asString(
      asRecord((await api("POST", "/auth/api-keys", { label: "script" }, member.session)).body)
        .raw_key,
      "raw key",
    );
    const recheck = () => runDb(Effect.flatMap(Oidc, (oidc) => oidc.recheckAll));

    expect(await recheck()).toBe(2);
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(200);

    issuer.failMe(503);
    issuer.setStanding("member-sub", "former");
    await recheck();
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(200);

    issuer.failMe(null);
    await recheck();
    expect((await api("GET", "/auth/me", undefined, member.session)).status).toBe(401);
    expect((await api("GET", "/auth/me", undefined, key)).status).toBe(401);
    expect((await viaOidc({ sub: "member-sub", email: "member@example.com" })).location).toBe(
      "http://localhost:5173/login?access=denied",
    );

    issuer.setStanding("admin-sub", "deleted");
    expect(await recheck()).toBe(1);
    expect((await api("GET", "/auth/me", undefined, admin.session)).status).toBe(401);
  });

  it("asks for the configured extra scopes", async () => {
    await viaOidc({ sub: "s", email: "s@example.com" });
    expect(issuer.authorizeRequests.at(-1)?.get("scope")).toBe(
      "openid profile email member_profile:read",
    );
  });

  const signInAsPlainUser = async (email: string) => {
    await runDb(
      Effect.flatMap(AuthService, (auth) =>
        auth.ensureUser(Schema.decodeUnknownSync(Email)(email)),
      ),
    );
    const signedIn = await viaOidc({ sub: `${email}-sub`, email, name: "plain" });
    return signedIn.session!;
  };
});
