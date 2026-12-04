import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeServices } from "@effect/platform-node";
import * as Stdio from "effect/Stdio";
import { citationsOf, SessionId, SessionExportSelection, Uuid } from "@great-minds/domain";
import {
  Cause,
  ConfigProvider,
  Console,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { login, loginWithToken, logout } from "../src/commands/account.ts";
import { callApi } from "../src/commands/api.ts";
import { ask } from "../src/commands/ask.ts";
import {
  deleteConversation,
  exportSession,
  listConversations,
} from "../src/commands/conversations.ts";
import { add } from "../src/commands/ingest.ts";
import { readDocument } from "../src/commands/reading.ts";
import { listRuns, update } from "../src/commands/runs.ts";
import { CliFetch } from "../src/connection.ts";
import { Credentials, CredentialsLive, type SavedCredentials } from "../src/credentials.ts";

const apiUrl = "https://test.local/v1";
const otherUrl = "https://other.local/v1";
const uuid = Schema.decodeUnknownSync(Uuid);
const vaultId = uuid("70000000-0000-4000-8000-000000000001");
const keyId = uuid("70000000-0000-4000-8000-000000000002");
const oldKeyId = uuid("70000000-0000-4000-8000-000000000003");
const runId = uuid("70000000-0000-4000-8000-000000000004");
const replyId = uuid("70000000-0000-4000-8000-000000000005");
const otherVault = uuid("70000000-0000-4000-8000-000000000006");
const now = "2026-11-06T00:00:00.000Z";

type Recorded = {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly auth: string | null;
  readonly body: string;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const noContent = () => new Response(null, { status: 204 });
const events = (snapshots: readonly unknown[]) =>
  new Response(
    [
      "event: connected\ndata: {}\n\n",
      ...snapshots.map((snapshot) => `data: ${JSON.stringify(snapshot)}\n\n`),
      "event: done\ndata: \n\n",
    ].join(""),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
const vaultDetail = () =>
  json(200, {
    id: vaultId,
    name: "One",
    owner_id: vaultId,
    created_at: now,
    role: "owner",
    member_count: 1,
    article_count: 0,
  });
const oneVault = () =>
  json(200, {
    items: [{ id: vaultId, name: "One", owner_id: vaultId, created_at: now }],
    pagination: { total: 1, limit: 50, offset: 0 },
    roles: {},
  });

let directory = "";
let requests: Recorded[] = [];
let stdout: string[] = [];
let stderr: string[] = [];
let route: (request: Recorded) => Response = () => json(404, {});
let stdin = "";

const fakeFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const recorded = {
    method: request.method,
    path: url.pathname,
    query: url.search,
    auth: request.headers.get("authorization"),
    body: await request.text(),
  };
  requests.push(recorded);
  return route(recorded);
};

const capture = Object.assign(Object.create(console), {
  log: (...parts: unknown[]) => void stdout.push(parts.join(" ")),
  error: (...parts: unknown[]) => void stderr.push(parts.join(" ")),
});

const layer = (env: Record<string, string>) =>
  Layer.mergeAll(
    CredentialsLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          Layer.succeed(CliFetch, fakeFetch),
          ConfigProvider.layer(ConfigProvider.fromUnknown({ GM_CONFIG_DIR: directory, ...env })),
        ),
      ),
    ),
    Layer.succeed(CliFetch, fakeFetch),
    NodeServices.layer,
    Stdio.layerTest({ stdin: Stream.make(new TextEncoder().encode(stdin)) }),
  );

type CliServices = Credentials | CliFetch | FileSystem.FileSystem | Stdio.Stdio;

const exit = <A, E>(effect: Effect.Effect<A, E, CliServices>, env: Record<string, string> = {}) =>
  Effect.runPromise(
    Effect.exit(effect).pipe(
      Effect.provideService(Console.Console, capture),
      Effect.provide(layer(env)),
    ),
  );
const run = async <A, E>(
  effect: Effect.Effect<A, E, CliServices>,
  env: Record<string, string> = {},
) => {
  const result = await exit(effect, env);
  if (Exit.isFailure(result)) throw new Error(`expected success, got ${String(result.cause)}`);
  return result.value;
};
const failureTag = async <A, E>(
  effect: Effect.Effect<A, E, CliServices>,
  env: Record<string, string> = {},
) => {
  const result = await exit(effect, env);
  if (Exit.isSuccess(result)) return "success";
  const error = Cause.findErrorOption(result.cause);
  return Option.isSome(error) &&
    typeof error.value === "object" &&
    error.value !== null &&
    "_tag" in error.value
    ? error.value._tag
    : "defect";
};

const credentialsFile = () => join(directory, "credentials.json");
const save = (saved: SavedCredentials) =>
  run(Effect.flatMap(Credentials, (credentials) => credentials.save(saved)));
const saveCredentials = (saved: {
  readonly api_url: string;
  readonly api_key: string;
  readonly api_key_id: Uuid | null;
  readonly vault_id: Uuid | null;
}) =>
  save({
    api_url: saved.api_url,
    vault_id: saved.vault_id,
    credential: { kind: "api_key", key: saved.api_key, key_id: saved.api_key_id },
  });
const saveSignIn = (saved: {
  readonly api_url: string;
  readonly refresh_token: string;
  readonly expires_at: number;
  readonly vault_id: Uuid | null;
}) =>
  save({
    api_url: saved.api_url,
    vault_id: saved.vault_id,
    credential: {
      kind: "oauth",
      access_token: "at_saved",
      refresh_token: saved.refresh_token,
      expires_at: saved.expires_at,
    },
  });
const savedFile = async () => JSON.parse(await readFile(credentialsFile(), "utf8"));
const form = (request: Recorded) => new URLSearchParams(request.body);
const tokens = (suffix: string) =>
  json(200, {
    access_token: `at_${suffix}`,
    refresh_token: `rt_${suffix}`,
    expires_in: 3600,
    token_type: "Bearer",
  });
let polls = 0;
const signInRoutes =
  (onRevoke: () => Response, approval: "approved" | "denied" | "expired" = "approved") =>
  (request: Recorded) => {
    if (request.path === "/v1/oauth/device/auth")
      return json(200, {
        device_code: "device-1",
        user_code: "WDJB-MJHT",
        verification_uri: "https://example.test/v1/oauth/device",
        verification_uri_complete: "https://example.test/v1/oauth/device?user_code=WDJB-MJHT",
        expires_in: 600,
        interval: 0,
      });
    if (request.path === "/v1/oauth/token") {
      polls += 1;
      if (polls < 2) return json(400, { error: "authorization_pending" });
      if (approval === "denied") return json(400, { error: "access_denied" });
      if (approval === "expired") return json(400, { error: "expired_token" });
      return tokens("new");
    }
    if (request.path === "/v1/auth/me")
      return json(200, {
        user_id: vaultId,
        email: "reader@example.com",
        admin: false,
        can_use_models: true,
        key: null,
      });
    if (request.path === "/v1/oauth/token/revocation") return onRevoke();
    return json(404, {});
  };
const signIn = (url: string) => login({ url: Option.some(url) });
const revoked = () => new Response(null, { status: 200 });

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "gm-cli-"));
  requests = [];
  stdout = [];
  stderr = [];
  route = () => json(404, {});
  polls = 0;
  stdin = "";
});

afterEach(() => rm(directory, { recursive: true, force: true }));

describe("gm login", () => {
  it("needs a server the first time, then remembers it", async () => {
    expect(await failureTag(login({ url: Option.none() }))).toBe("ServerNeeded");
    expect(requests).toEqual([]);
    route = signInRoutes(revoked);
    await run(signIn(apiUrl));
    await run(login({ url: Option.none() }));
    expect(await savedFile()).toMatchObject({ api_url: apiUrl });
  });

  it("saves the sign-in owner-readable, keeps the vault and signs out the sign-in it replaces", async () => {
    await saveSignIn({
      api_url: apiUrl,
      refresh_token: "rt_old",
      expires_at: 0,
      vault_id: vaultId,
    });
    route = signInRoutes(revoked);
    await run(signIn(apiUrl));

    expect(requests.map((request) => request.path)).toEqual([
      "/v1/oauth/device/auth",
      "/v1/oauth/token",
      "/v1/oauth/token",
      "/v1/auth/me",
      "/v1/oauth/token/revocation",
    ]);
    expect(Object.fromEntries(form(requests[0]!))).toMatchObject({
      client_id: "gm-cli",
      scope: "read ask change",
    });
    expect(form(requests[1]!).get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:device_code",
    );
    expect(requests[3]).toMatchObject({ auth: "Bearer at_new" });
    expect(form(requests[4]!).get("token")).toBe("rt_old");
    expect(stderr.join("\n")).toContain("https://example.test/v1/oauth/device?user_code=WDJB-MJHT");
    expect((await stat(credentialsFile())).mode & 0o777).toBe(0o600);
    expect(await savedFile()).toEqual({
      api_url: apiUrl,
      vault_id: vaultId,
      credential: {
        kind: "oauth",
        access_token: "at_new",
        refresh_token: "rt_new",
        expires_at: expect.any(Number),
      },
    });
  });

  it("stops with a named error when the browser cancels or the code expires", async () => {
    route = signInRoutes(revoked, "denied");
    expect(await failureTag(signIn(apiUrl))).toBe("LoginCancelled");
    polls = 0;
    route = signInRoutes(revoked, "expired");
    expect(await failureTag(signIn(apiUrl))).toBe("LoginExpired");
    await expect(stat(credentialsFile())).rejects.toThrow();
  });

  it("explains how to sign in with a key when the server cannot start a browser sign-in", async () => {
    route = () => new Response("not found", { status: 404 });
    const result = await exit(signIn(apiUrl));
    expect(Exit.isFailure(result) && String(result.cause)).toContain("gm login --with-token");
  });

  it("leaves an API key saved before alone and names it", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_old",
      api_key_id: oldKeyId,
      vault_id: null,
    });
    route = signInRoutes(revoked);
    await run(signIn(apiUrl));

    expect(requests.some((request) => request.method === "DELETE")).toBe(false);
    expect(await savedFile()).toMatchObject({ credential: { kind: "oauth" } });
    expect(stderr.some((line) => line.includes(oldKeyId))).toBe(true);
  });
});

describe("a saved sign-in", () => {
  const vaults = (request: Recorded) =>
    request.path === "/v1/oauth/token"
      ? tokens("renewed")
      : request.path === "/v1/vaults"
        ? oneVault()
        : json(404, {});
  const listVaults = callApi({ method: "GET", path: "/vaults", data: Option.none() });

  it("is renewed once when it is about to expire, even by commands running at once", async () => {
    await saveSignIn({ api_url: apiUrl, refresh_token: "rt_old", expires_at: 0, vault_id: null });
    route = vaults;
    await Promise.all([run(listVaults), run(listVaults)]);

    const renewals = requests.filter((request) => request.path === "/v1/oauth/token");
    expect(renewals).toHaveLength(1);
    expect(Object.fromEntries(form(renewals[0]!))).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "rt_old",
      client_id: "gm-cli",
    });
    const reads = requests.filter((request) => request.path === "/v1/vaults");
    expect(reads.map((request) => request.auth)).toEqual([
      "Bearer at_renewed",
      "Bearer at_renewed",
    ]);
    expect(await savedFile()).toMatchObject({ credential: { refresh_token: "rt_renewed" } });
    await expect(stat(join(directory, "credentials.lock"))).rejects.toThrow();
  });

  it("is used as is until it is about to expire", async () => {
    await saveSignIn({
      api_url: apiUrl,
      refresh_token: "rt_old",
      expires_at: Date.now() + 10 * 60 * 1000,
      vault_id: null,
    });
    route = vaults;
    await run(listVaults);
    expect(requests.map((request) => [request.path, request.auth])).toEqual([
      ["/v1/vaults", "Bearer at_saved"],
    ]);
  });

  it("ends with a named error once the server has revoked it", async () => {
    await saveSignIn({ api_url: apiUrl, refresh_token: "rt_old", expires_at: 0, vault_id: null });
    route = () => json(400, { error: "invalid_grant" });
    expect(await failureTag(listVaults)).toBe("SignInEnded");
  });
});

describe("gm login --with-token", () => {
  const me = (key: unknown) => () =>
    json(200, {
      user_id: vaultId,
      email: "reader@example.com",
      admin: false,
      can_use_models: true,
      key,
    });
  const scope = { key_id: keyId, vault_ids: null, can_ask: true, can_change: false };

  it("checks the key with the server, saves it and names the key it replaces", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_old",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    stdin = "gm_pasted\n";
    route = me(scope);
    await run(loginWithToken({ url: Option.none() }));
    expect(requests).toEqual([
      { method: "GET", path: "/v1/auth/me", query: "", auth: "Bearer gm_pasted", body: "" },
    ]);
    expect(await savedFile()).toEqual({
      api_url: apiUrl,
      vault_id: vaultId,
      credential: { kind: "api_key", key: "gm_pasted", key_id: keyId },
    });
    expect(stderr.join("\n")).toContain(oldKeyId);
  });

  it("refuses what is not an API key and a key the server rejects, saving nothing", async () => {
    stdin = "eyJhbGciOi.session.token";
    expect(await failureTag(loginWithToken({ url: Option.some(apiUrl) }))).toBe("TokenNotApiKey");
    expect(requests).toEqual([]);
    stdin = "gm_session_shaped";
    route = me(null);
    expect(await failureTag(loginWithToken({ url: Option.some(apiUrl) }))).toBe("TokenNotApiKey");
    stdin = "gm_revoked";
    route = () => json(401, { _tag: "Unauthorized", detail: "Invalid credentials" });
    expect(await failureTag(loginWithToken({ url: Option.some(apiUrl) }))).toBe("TokenRejected");
    await expect(stat(credentialsFile())).rejects.toThrow();
  });
});

describe("gm logout", () => {
  it("revokes a saved key and removes it", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: null,
    });
    route = noContent;
    await run(logout());
    expect(requests).toMatchObject([
      { method: "DELETE", path: `/v1/auth/api-keys/${oldKeyId}`, auth: "Bearer gm_saved" },
    ]);
    await expect(stat(credentialsFile())).rejects.toThrow();
  });

  it("revokes a saved sign-in and removes it", async () => {
    await saveSignIn({ api_url: apiUrl, refresh_token: "rt_saved", expires_at: 0, vault_id: null });
    route = revoked;
    await run(logout());
    expect(requests.map((request) => request.path)).toEqual(["/v1/oauth/token/revocation"]);
    expect(Object.fromEntries(form(requests[0]!))).toMatchObject({
      token: "rt_saved",
      client_id: "gm-cli",
    });
    await expect(stat(credentialsFile())).rejects.toThrow();
  });

  it("keeps what it could not revoke and fails, so it can be retried", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: null,
    });
    route = () => json(503, { _tag: "ServiceUnavailable", detail: "busy" });
    expect(await failureTag(logout())).toBe("KeyNotRevoked");
    expect(await savedFile()).toMatchObject({ credential: { key_id: oldKeyId } });
    await saveSignIn({ api_url: apiUrl, refresh_token: "rt_saved", expires_at: 0, vault_id: null });
    expect(await failureTag(logout())).toBe("SignInNotRevoked");
    expect(await savedFile()).toMatchObject({ credential: { refresh_token: "rt_saved" } });
  });
});

describe("credentials", () => {
  it("an unreadable credentials file blocks neither login nor logout", async () => {
    await writeFile(credentialsFile(), "{broken", { mode: 0o600 });
    await run(logout());
    await expect(stat(credentialsFile())).rejects.toThrow();
    await writeFile(credentialsFile(), "{broken", { mode: 0o600 });
    route = signInRoutes(revoked);
    await run(signIn(apiUrl));
    expect(await savedFile()).toMatchObject({ credential: { access_token: "at_new" } });
  });

  it("a saved key and vault stay with their own server", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    expect(
      await failureTag(
        listRuns({
          vault: Option.none(),
          limit: 20,
          offset: 0,
          status: Option.none(),
          json: false,
        }),
        {
          GM_API_URL: otherUrl,
        },
      ),
    ).toBe("NotSignedIn");
    expect(requests).toEqual([]);

    route = signInRoutes(revoked);
    await run(signIn(otherUrl));
    expect(requests.some((request) => request.path === "/v1/oauth/token/revocation")).toBe(false);
    expect(await savedFile()).toMatchObject({ api_url: otherUrl, vault_id: null });
  });

  it("a GM_API_KEY never borrows the saved default vault", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: otherVault,
    });
    route = (request) =>
      request.path === "/v1/vaults"
        ? oneVault()
        : json(200, { items: [], pagination: { total: 0, limit: 20, offset: 0 } });
    await run(
      listRuns({ vault: Option.none(), limit: 20, offset: 0, status: Option.none(), json: false }),
      {
        GM_API_KEY: "gm_env",
      },
    );
    expect(requests.map((request) => request.path)).toEqual([
      "/v1/vaults",
      `/v1/vaults/${vaultId}/jobs`,
    ]);
    expect(requests.every((request) => request.auth === "Bearer gm_env")).toBe(true);
  });
});

describe("gm ask", () => {
  const reply = (status: string, answer: string, sources: readonly unknown[]) => ({
    reply_id: replyId,
    session_id: "00000000-0000-4000-8000-00000000c001",
    status,
    answer,
    citations: citationsOf(answer),
    sources,
    error: null,
    version: 1,
    created_at: now,
    updated_at: now,
  });
  const source = (type: string, label: string, title: string | null) => ({
    label,
    type,
    document_id: null,
    title,
    scope: type === "search" ? "kb" : null,
    path: null,
    thinking: null,
  });

  it("shows the steps on stderr, then prints the answer and the sources it cites", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    route = (request) => {
      if (request.path === `/v1/vaults/${vaultId}`) return vaultDetail();
      if (request.method === "POST" && request.path === `/v1/vaults/${vaultId}/replies`)
        return json(202, { reply_id: replyId, session_id: "00000000-0000-4000-8000-00000000c001" });
      if (request.path === `/v1/vaults/${vaultId}/replies/${replyId}/stream`) {
        expect(stderr[0]).toContain(`gm reply stop ${replyId} --vault ${vaultId}`);
        expect(stderr[1]).toContain("session 00000000-0000-4000-8000-00000000c001");
        return events([
          reply("running", "", [source("search", "liquidationism", null)]),
          reply("completed", "It was a tendency ([Liquidationism](wiki/liquidationism.md)).", [
            source("search", "liquidationism", null),
            source("article", "wiki/liquidationism.md", "Liquidationism"),
          ]),
        ]);
      }
      return json(404, {});
    };
    await run(
      ask({
        question: "What was liquidationism?",
        session: Option.none(),
        vault: Option.none(),
        json: false,
      }),
    );

    expect(requests.every((request) => request.auth === "Bearer gm_saved")).toBe(true);
    expect(JSON.parse(requests[1]?.body ?? "{}")).toMatchObject({
      question: "What was liquidationism?",
      session: { kind: "new" },
    });
    expect(stderr[2]).toBe('  searching for "liquidationism"');
    expect(stdout).toEqual([
      "It was a tendency ([Liquidationism](wiki/liquidationism.md)).",
      "",
      "Sources:",
      "  [1] Liquidationism  wiki/liquidationism.md",
    ]);
  });
});

describe("gm update", () => {
  const stage = (status: string) => ({
    key: "writing",
    label: "Writing",
    title: "Writing articles",
    status,
    steps: [],
    warnings: [],
  });
  const snapshot = (
    status: string,
    track: readonly unknown[],
    outcome: unknown,
    warnings: readonly unknown[] = [],
  ) => ({
    id: runId,
    vault_id: vaultId,
    trigger: "manual",
    job_status: status,
    phase: status === "completed" ? "publish" : "render",
    phase_status: status === "completed" ? "completed" : "progress",
    stages: [],
    warnings,
    track,
    outcome,
    created_at: now,
    updated_at: now,
    completed_at: status === "completed" ? now : null,
  });
  const accepted = (status = 202) =>
    json(status, {
      id: runId,
      vault_id: vaultId,
      trigger: "manual",
      source_id: null,
      status: "pending",
      current_phase: "",
      phase_status: "",
      stages: [],
      warnings: [],
      error: null,
      created_at: now,
      updated_at: now,
      completed_at: null,
    });

  it("follows the stages and lists what changed, including merges and what was left out", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    route = (request) => {
      if (request.path === `/v1/vaults/${vaultId}`) return vaultDetail();
      if (request.method === "POST" && request.path === `/v1/vaults/${vaultId}/compile`)
        return accepted();
      if (request.path === `/v1/vaults/${vaultId}/jobs/${runId}/stream`)
        return events([
          snapshot("running", [stage("running")], null),
          snapshot(
            "completed",
            [stage("completed")],
            {
              sources: 0,
              added: [],
              changed: [{ title: "Liquidationism", file_path: "wiki/liquidationism.md" }],
              removed: [
                {
                  title: "Liquidationism Debate",
                  file_path: "archive/x/liquidationism-debate.md",
                  merged_into: { title: "Liquidationism", file_path: "wiki/liquidationism.md" },
                },
              ],
              unchanged: 380,
            },
            [
              {
                phase: "write_articles",
                message: "of 509 articles could not be written",
                count: 1,
                items: ["Peat Extraction"],
              },
            ],
          ),
        ]);
      return json(404, {});
    };
    await run(update({ vault: Option.none(), json: false }));

    expect(stderr).toEqual([
      `Update ${runId} (gm run ${runId} to follow it again)`,
      "… Writing articles",
      "✓ Writing articles",
      "Left out: 1 of 509 articles could not be written",
      "  Peat Extraction",
    ]);
    expect(stdout).toEqual([
      "1 updated, 1 removed.",
      "",
      "Updated:",
      "  Liquidationism",
      "",
      "Removed:",
      "  Liquidationism Debate  (merged into Liquidationism)",
    ]);
  });
  it("gm add uploads only new supported files from a folder, then follows the run", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    const folder = join(directory, "notes");
    await mkdir(join(folder, "sub"), { recursive: true });
    await mkdir(join(folder, ".obsidian"), { recursive: true });
    await writeFile(join(folder, "new.md"), "# New\n");
    await writeFile(join(folder, "sub", "known.md"), "# Known\n");
    await writeFile(join(folder, "photo.png"), "not text");
    await writeFile(join(folder, ".obsidian", "workspace.json"), "{}");
    const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
    const newHash = hashOf("# New\n");
    route = (request) => {
      if (request.path === `/v1/vaults/${vaultId}`) return vaultDetail();
      if (request.path === `/v1/vaults/${vaultId}/file-ingests/check-dupes`)
        return json(200, { existing: [hashOf("# Known\n")] });
      if (request.path === `/v1/vaults/${vaultId}/file-ingests`) {
        const { batch_id, files } = JSON.parse(request.body);
        return json(201, {
          id: batch_id,
          vault_id: vaultId,
          created_by: vaultId,
          status: "uploading",
          error: null,
          expires_at: now,
          files: files.map((file: { readonly name: string; readonly hash: string }) => ({
            ...file,
            size: 6,
            mimetype: "",
            status: "pending",
            error: null,
            source_id: null,
          })),
          targets: files.map((file: { readonly hash: string }) => ({
            hash: file.hash,
            transport: "api",
          })),
        });
      }
      if (request.path.endsWith(`/files/${newHash}`) || request.path.endsWith("/complete"))
        return noContent();
      if (request.path.endsWith("/commit")) return accepted(200);
      if (request.path === `/v1/vaults/${vaultId}/jobs/${runId}/stream`)
        return events([snapshot("completed", [stage("completed")], null)]);
      return json(404, {});
    };
    await run(add({ paths: [folder], vault: Option.none(), json: false }));
    const created = requests.find((request) => request.path.endsWith("/file-ingests"));
    expect(JSON.parse(created?.body ?? "{}").files).toEqual([
      { name: "new.md", size: 6, hash: newHash, mimetype: "" },
    ]);
    expect(
      requests.map((request) => request.path).filter((path) => path.includes("/files/")),
    ).toHaveLength(2);
    expect(requests.some((request) => request.path.endsWith("/commit"))).toBe(true);
    expect(stdout).toEqual(["Update finished."]);
  });
});

describe("reading", () => {
  it.each(["pdf", "markdown"] as const)(
    "exports %s through the shared API without overwriting private files",
    async (format) => {
      const session = SessionId.make("00000000-0000-4000-8000-00000000c002");
      const pdf = Buffer.from([37, 80, 68, 70, 45, 0, 255]);
      const markdown = "# Conversation\n\nCafé — a cited answer.[^1]\n";
      const selection = Schema.decodeUnknownSync(SessionExportSelection)({
        messages: [{ session_id: session, exchange_id: replyId, role: "assistant" }],
      });
      route = (request) => {
        if (request.path === `/v1/vaults/${vaultId}`) return vaultDetail();
        if (request.path.endsWith("/export"))
          return format === "pdf"
            ? new Response(pdf, { headers: { "content-type": "application/pdf" } })
            : new Response(markdown, { headers: { "content-type": "text/markdown" } });
        return json(404, {});
      };
      const env = { GM_API_KEY: "gm_export", GM_VAULT: vaultId, GM_API_URL: apiUrl };
      const input = {
        session,
        vault: Option.none(),
        format,
        paper: "us-letter" as const,
        messages: Option.some(selection.messages),
        output: join(directory, `selected.${format}`),
        json: true,
      };
      await run(exportSession(input), env);
      expect(requests.at(-1)).toMatchObject({
        method: "POST",
        auth: "Bearer gm_export",
        path: `/v1/vaults/${vaultId}/sessions/${session}/export`,
      });
      expect(JSON.parse(requests.at(-1)!.body)).toEqual({
        ...selection,
        format,
        paper: "us-letter",
      });
      expect(await readFile(input.output)).toEqual(format === "pdf" ? pdf : Buffer.from(markdown));
      expect((await stat(input.output)).mode & 0o777).toBe(0o600);
      expect(stdout).toEqual([JSON.stringify({ path: input.output, format }, null, 2)]);
      expect(stderr).toEqual([]);
      await writeFile(input.output, "keep this file");
      expect(Exit.isFailure(await exit(exportSession(input), env))).toBe(true);
      expect(await readFile(input.output, "utf8")).toBe("keep this file");
      await run(
        exportSession({
          ...input,
          messages: Option.none(),
          output: join(directory, `whole.${format}`),
        }),
        env,
      );
      expect(JSON.parse(requests.at(-1)!.body)).toEqual({ format, paper: "us-letter" });
      route = (request) =>
        request.path === `/v1/vaults/${vaultId}`
          ? vaultDetail()
          : json(409, { _tag: "Conflict", detail: "Still saving" });
      const failedOutput = join(directory, "failed");
      expect(await failureTag(exportSession({ ...input, output: failedOutput }), env)).toBe(
        "Conflict",
      );
      await expect(stat(failedOutput)).rejects.toMatchObject({ code: "ENOENT" });
    },
  );

  it("gm read prints a document's text and says when it is archived", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: vaultId,
    });
    route = (request) => {
      if (request.path === `/v1/vaults/${vaultId}`) return vaultDetail();
      if (request.path === `/v1/vaults/${vaultId}/doc`)
        return json(200, {
          article: {
            kind: "wiki",
            id: vaultId,
            vault_id: vaultId,
            topic_id: vaultId,
            file_path: "archive/x/old.md",
            body_hash: "hash",
            title: "Old",
            precis: "",
            tags: [],
            created_at: now,
            updated_at: now,
            slug: "old",
          },
          body: "# Old\n\nText.",
          archived: true,
          superseded_by: "wiki/new.md",
        });
      return json(404, {});
    };
    await run(readDocument({ path: "archive/x/old.md", vault: Option.none(), json: false }));
    expect(stdout).toEqual(["# Old\n\nText."]);
    expect(stderr).toEqual(["This article is archived; see wiki/new.md."]);
  });

  it("gm conversations lists across vaults with a search, and gm conversation delete removes one", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: null,
    });
    const conversation = Schema.decodeUnknownSync(SessionId)(
      "00000000-0000-4000-8000-00000000c001",
    );
    route = (request) => {
      if (request.path === "/v1/me/conversations" && request.method === "GET")
        return json(200, {
          items: [
            {
              id: conversation,
              query: "Who were the otzovists?",
              created_at: now,
              updated_at: now,
              user_id: keyId,
              origin: null,
              origin_title: null,
              vault_id: otherVault,
              vault_name: null,
              answer_excerpt: null,
            },
          ],
          pagination: { total: 1, limit: 20, offset: 0 },
        });
      if (request.path === `/v1/me/conversations/${conversation}` && request.method === "DELETE")
        return noContent();
      return json(404, {});
    };
    await run(
      listConversations({ limit: 20, offset: 0, search: Option.some("otzov"), json: false }),
    );
    expect(stdout).toEqual([
      `${conversation}  2026-11-06 00:00  ${otherVault}  Who were the otzovists?`,
    ]);
    expect(requests.map((request) => `${request.method} ${request.path}${request.query}`)).toEqual([
      "GET /v1/me/conversations?limit=20&offset=0&search=otzov",
    ]);
    stdout = [];
    await run(deleteConversation({ session: conversation, json: false }));
    expect(stdout).toEqual([`Deleted conversation ${conversation}.`]);
    expect(requests.at(-1)).toMatchObject({
      method: "DELETE",
      path: `/v1/me/conversations/${conversation}`,
      auth: "Bearer gm_saved",
    });
  });

  it("gm api sends the method, path and body with the saved key, and fails on an error status", async () => {
    await saveCredentials({
      api_url: apiUrl,
      api_key: "gm_saved",
      api_key_id: oldKeyId,
      vault_id: null,
    });
    route = (request) =>
      request.path === "/v1/vaults" ? json(200, { ok: true }) : json(403, { detail: "no" });
    await run(callApi({ method: "post", path: "/vaults", data: Option.some('{"name":"x"}') }));
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/v1/vaults",
      auth: "Bearer gm_saved",
      body: '{"name":"x"}',
    });
    expect(stdout).toEqual(['{"ok":true}']);
    expect(
      await failureTag(callApi({ method: "get", path: "vaults/x", data: Option.none() })),
    ).toBe("ApiCallFailed");
  });
});

describe("the gm command", { timeout: 30_000 }, () => {
  const gm = (args: readonly string[]) =>
    spawnSync(process.execPath, [new URL("../src/main.ts", import.meta.url).pathname, ...args], {
      env: {
        ...process.env,
        GM_CONFIG_DIR: directory,
        GM_API_KEY: "",
        GM_API_URL: "",
        GM_VAULT: "",
      },
      encoding: "utf8",
    });

  it("rejects invalid export arguments before connecting", () => {
    expect(gm(["export", "--help"]).status).toBe(0);
    for (const args of [[], ["--messages", "[]"], ["--messages", "not-json"]]) {
      const result = gm([
        "export",
        "s",
        ...args,
        ...(args.length === 0 ? [] : ["--output", join(directory, "export")]),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).not.toContain("not signed in");
    }
  });

  it("exits 0 for help, 1 with a one-line error for a failure", () => {
    expect(gm([]).status).toBe(0);
    expect(gm(["nonsense"]).status).toBe(1);
    const failed = gm(["runs"]);
    expect(failed.status).toBe(1);
    expect(failed.stderr.trim()).toBe(
      "gm: not signed in: run gm login --url <server API URL>, set GM_API_KEY and GM_API_URL, or run a Great Minds server on this computer (great-minds init, then great-minds serve)",
    );
  });
});
