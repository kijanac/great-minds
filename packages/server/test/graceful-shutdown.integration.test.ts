import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Option, Schema } from "effect";
import { Agent, fetch as socketFetch } from "undici";
import { beforeEach, describe, expect, it } from "vitest";

import { failure, openLocal } from "./fixtures/history-storage.ts";
import {
  replyHistoryTestDatabaseUrl,
  resetWorkflowQueue,
  runHistoryDatabase,
} from "./fixtures/reply-history-database.ts";
import * as SqlClient from "effect/sql/SqlClient";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

const availablePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close();
        reject(new Error("failed to allocate a port"));
        return;
      }
      probe.close((error) => (error === undefined ? resolve(address.port) : reject(error)));
    });
  });

const ServerListening = Schema.fromJsonString(
  Schema.Struct({ event: Schema.Literal("server_listening"), url: Schema.String }),
);
const decodeServerListening = Schema.decodeUnknownOption(ServerListening);

const mainEnv = (dataDir: string, port: number) => ({
  ...process.env,
  DATABASE_URL: replyHistoryTestDatabaseUrl,
  JWT_SECRET: "graceful-shutdown-test-secret",
  STORAGE_BACKEND: "local",
  DATA_DIR: dataDir,
  GM_CONFIG_DIR: join(dataDir, "config"),
  HOST: "127.0.0.1",
  PORT: String(port),
});

const runAdmin = (dataDir: string, port: number, args: readonly string[]) =>
  new Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }>(
    (resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", "packages/server/src/main.ts", ...args],
        { cwd: repoRoot, env: mainEnv(dataDir, port), stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => (stdout += chunk));
      child.stderr.on("data", (chunk: string) => (stderr += chunk));
      child.once("error", reject);
      child.once("exit", (code) => resolve({ code, stdout, stderr }));
    },
  );

const startMain = (dataDir: string, port: number, env: Record<string, string> = {}) => {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "packages/server/src/main.ts", "serve"],
    {
      cwd: repoRoot,
      env: { ...mainEnv(dataDir, port), ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  let pendingLine = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    output += chunk;
  });
  const listening = new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      const lines = (pendingLine + chunk).split("\n");
      pendingLine = lines.pop() ?? "";
      for (const line of lines) {
        const event = decodeServerListening(line);
        if (Option.isSome(event)) resolve(event.value.url);
      }
    });
    child.once("error", reject);
    child.once("exit", (code, signal) =>
      reject(
        new Error(`main exited before listening (${String(code)}/${String(signal)})\n${output}`),
      ),
    );
  });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  };
  return { child, listening, stop };
};

describe("production process lifetime", () => {
  beforeEach(resetWorkflowQueue);

  it("runs admin commands beside a server on local storage", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "gm-admin-"));
    const port = await availablePort();
    const main = startMain(dataDir, port);
    try {
      const url = await main.listening;
      const created = await runAdmin(dataDir, port, [
        "keys",
        "create",
        "--email",
        "operator-made@example.com",
      ]);
      expect(created.stderr).not.toContain("LocalStoreWriterBusy");
      expect(created.code).toBe(0);
      const key = created.stdout.trim();
      expect(key).toMatch(/^gm_/);
      const vaults = await fetch(`${url}/v1/vaults`, {
        headers: { authorization: `Bearer ${key}` },
      });
      expect(vaults.status).toBe(200);
      const body = (await vaults.json()) as { readonly items: readonly unknown[] };
      expect(body.items).toHaveLength(1);
      const code = await runAdmin(dataDir, port, [
        "users",
        "code",
        "--email",
        "operator-made@example.com",
      ]);
      expect(code.code).toBe(0);
      expect(code.stdout.trim()).not.toBe("");
    } finally {
      await main.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("serves the local owner over the per-user socket without credentials", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "gm-local-"));
    const port = await availablePort();
    const main = startMain(dataDir, port);
    const socketPath = join(dataDir, "config", "server.sock");
    const dispatcher = new Agent({ connect: { socketPath } });
    const local = (
      path: string,
      init: { method?: string; headers?: Record<string, string>; body?: string } = {},
    ) => socketFetch(`http://localhost/v1${path}`, { ...init, dispatcher });
    try {
      const url = await main.listening;
      expect((await stat(socketPath)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dataDir, "config"))).mode & 0o777).toBe(0o700);
      expect((await local("/auth/me")).status).toBe(401);

      const bare = await runAdmin(dataDir, port, ["init"]);
      expect(bare.code).toBe(0);
      const anonymous = (await (await local("/auth/me")).json()) as { readonly user_id: string };
      expect(anonymous).toMatchObject({ email: null, key: null });
      expect((await runAdmin(dataDir, port, ["init"])).code).toBe(0);
      expect(await (await local("/auth/me")).json()).toMatchObject({
        user_id: anonymous.user_id,
      });
      const ownVaults = (await (await local("/vaults")).json()) as {
        readonly items: readonly { readonly name: string }[];
      };
      expect(ownVaults.items.map((vault) => vault.name)).toEqual(["My vault"]);

      const init = await runAdmin(dataDir, port, ["init", "--email", "Owner@Example.com"]);
      expect(init.code).toBe(0);
      expect(init.stderr).toContain("The previous account is no longer this server's local owner");
      const me = await local("/auth/me");
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({ email: "owner@example.com", key: null });
      expect((await fetch(`${url}/v1/auth/me`)).status).toBe(401);

      const key = (
        await runAdmin(dataDir, port, [
          "keys",
          "create",
          "--email",
          "owner@example.com",
          "--no-change",
        ])
      ).stdout.trim();
      const keyed = await local("/auth/me", { headers: { authorization: `Bearer ${key}` } });
      expect(await keyed.json()).toMatchObject({ key: { can_change: false } });
      expect(
        (await local("/auth/me", { headers: { authorization: "Bearer gm_wrong" } })).status,
      ).toBe(401);

      const mcp = await local("/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "t", version: "1" },
          },
        }),
      });
      expect(mcp.status).toBe(200);
      expect(await mcp.text()).toContain("great-minds");

      const gm = (args: readonly string[], input = "", path = process.env.PATH ?? "") =>
        new Promise<{
          readonly code: number | null;
          readonly stdout: string;
          readonly stderr: string;
        }>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            ["--experimental-strip-types", "packages/cli/src/main.ts", ...args],
            {
              cwd: repoRoot,
              env: { PATH: path, GM_CONFIG_DIR: join(dataDir, "config") },
              stdio: ["pipe", "pipe", "pipe"],
            },
          );
          let stdout = "";
          let stderr = "";
          child.stdout.setEncoding("utf8");
          child.stderr.setEncoding("utf8");
          child.stdout.on("data", (chunk: string) => (stdout += chunk));
          child.stderr.on("data", (chunk: string) => (stderr += chunk));
          child.once("error", reject);
          child.once("exit", (code) => resolve({ code, stdout, stderr }));
          child.stdin.end(input);
        });
      const vaults = await gm(["vaults", "--json"]);
      expect(vaults.stderr).toBe("");
      expect(JSON.parse(vaults.stdout)).toHaveLength(1);

      const bridged = await gm(
        ["mcp"],
        [
          {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "agent", version: "1" },
            },
          },
          { jsonrpc: "2.0", method: "notifications/initialized" },
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "list_vaults", arguments: {} },
          },
        ]
          .map((message) => JSON.stringify(message))
          .join("\n") + "\n",
      );
      expect(bridged.code).toBe(0);
      const answers = bridged.stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(answers.map((answer) => answer.id)).toEqual([1, 2]);
      expect(answers[1].result.isError).toBeFalsy();
      expect(JSON.stringify(answers[1].result)).toContain("owner@example.com");

      const opened = await gm(["open"], "", join(dataDir, "no-browser"));
      expect(opened.code).toBe(0);
      const link = /https?:\/\/\S+/.exec(opened.stderr)?.[0] ?? "";
      const code = new URLSearchParams(new URL(link).hash.slice(1)).get("link") ?? "";
      const redeemed = await fetch(`${url}/v1/auth/links/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      expect(redeemed.status).toBe(204);
      const [session = ""] = redeemed.headers.getSetCookie()[0]?.split(";") ?? [];
      expect(session).toMatch(/^gm_session=./);
      const signedIn = await fetch(`${url}/v1/auth/me`, { headers: { cookie: session } });
      expect(await signedIn.json()).toMatchObject({ email: "owner@example.com" });
    } finally {
      await dispatcher.close();
      await main.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("serves the built web app from WEB_DIR beside the API", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "gm-web-"));
    const web = join(dataDir, "web");
    await mkdir(join(web, "_app", "immutable"), { recursive: true });
    await writeFile(join(web, "index.html"), "<!doctype html><title>Great Minds</title>");
    await writeFile(join(web, "_app", "immutable", "start.js"), "export {};");
    const main = startMain(dataDir, await availablePort(), {
      WEB_DIR: web,
      GM_RELEASE: "0123456789abcdef0123456789abcdef01234567",
    });
    try {
      const url = await main.listening;
      const html = { accept: "text/html" };
      for (const path of ["/", "/library", "/login"]) {
        const page = await fetch(`${url}${path}`, { headers: html });
        expect(page.status).toBe(200);
        expect(await page.text()).toContain("<title>Great Minds</title>");
        expect(page.headers.get("cache-control")).toBe("no-cache");
      }
      const asset = await fetch(`${url}/_app/immutable/start.js`);
      expect(asset.headers.get("content-type")).toContain("javascript");
      expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      const release = { status: "ok", release: "0123456789abcdef0123456789abcdef01234567" };
      expect(await (await fetch(`${url}/health`)).json()).toEqual(release);
      expect(await (await fetch(`${url}/v1/health`)).json()).toEqual(release);
      expect((await fetch(`${url}/v1/auth/me`, { headers: html })).status).toBe(401);
      expect((await fetch(`${url}/v1/missing`)).status).toBe(404);
      expect((await fetch(`${url}/missing.js`)).status).toBe(404);
      expect((await fetch(`${url}/..%2f..%2fetc%2fpasswd`, { headers: html })).status).not.toBe(
        500,
      );
    } finally {
      await main.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("SIGTERM closes the server, releases the local store writer lock and exits 0", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "gm-shutdown-"));
    const main = startMain(dataDir, await availablePort());
    try {
      const url = await main.listening;
      expect((await fetch(`${url}/health`)).status).toBe(200);
      const whileServing = await Effect.runPromise(Effect.scoped(Effect.exit(openLocal(dataDir))));
      expect(failure(whileServing)).toMatchObject({ _tag: "LocalStoreWriterBusy" });

      const exited = once(main.child, "exit");
      main.child.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);

      await Effect.runPromise(Effect.scoped(openLocal(dataDir)));
      await expect(fetch(`${url}/health`)).rejects.toThrow();
    } finally {
      await main.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("SIGTERM lets a reply that is mid-answer finish, without calling the model again", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "gm-stop-reply-"));
    const requests: string[] = [];
    let finishAnswer = () => {};
    const frame = (res: ServerResponse, chunk: unknown) =>
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    const provider = createHttpServer((req, res) => {
      req.resume();
      requests.push(`${req.method} ${req.url?.split("?")[0]}`);
      const chats = requests.filter((request) => request === "POST /chat/completions").length;
      if (req.method !== "POST") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (chats === 1) {
        frame(res, {
          id: "gen-1",
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: "end", function: { name: "answer", arguments: "{}" } },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        });
        res.end("data: [DONE]\n\n");
        return;
      }
      frame(res, { id: "gen-2", choices: [{ delta: { content: "partial" } }] });
      finishAnswer = () => {
        frame(res, {
          id: "gen-2",
          choices: [{ delta: { content: " and done." }, finish_reason: "stop" }],
        });
        res.end("data: [DONE]\n\n");
      };
    });
    await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    if (address === null || typeof address === "string") throw new Error("no provider port");
    const env = {
      OPENROUTER_API_KEY: "stop-reply-test-key",
      OPENROUTER_API_URL: `http://127.0.0.1:${address.port}`,
      QUERY_MODEL: "stop-reply/model",
      QUERY_FALLBACK_MODELS: "stop-reply/fallback",
    };
    const replyId = randomUUID();
    const reply = () =>
      runHistoryDatabase(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{
            status: string;
            answer: string;
            error: string | null;
          }>`SELECT status, answer, error FROM replies WHERE id = ${replyId}`;
          return rows[0];
        }),
      );
    const until = async (what: string, check: () => Promise<boolean>) => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (await check()) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timed out waiting for ${what}`);
    };
    const port = await availablePort();
    const main = startMain(dataDir, port, env);
    let restarted: ReturnType<typeof startMain> | undefined;
    try {
      const url = await main.listening;
      const created = await runAdmin(dataDir, port, [
        "keys",
        "create",
        "--email",
        "stop-reply@example.com",
        "--sponsored",
      ]);
      expect(created.code, created.stderr).toBe(0);
      const headers = {
        authorization: `Bearer ${created.stdout.trim()}`,
        "content-type": "application/json",
      };
      const vaults = (await (await fetch(`${url}/v1/vaults`, { headers })).json()) as {
        readonly items: readonly { readonly id: string }[];
      };
      const accepted = await fetch(`${url}/v1/vaults/${vaults.items[0]?.id}/replies`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          question: "Does a release interrupt this?",
          reply_id: replyId,
          exchange_id: randomUUID(),
          session: { kind: "new", idempotency_key: randomUUID() },
        }),
      });
      expect(accepted.status).toBe(202);
      await until("the answer to start", async () => (await reply())?.answer === "partial");

      // Longer than the engine's 15-second default, which used to abandon the answer here.
      const exited = once(main.child, "exit");
      main.child.kill("SIGTERM");
      setTimeout(() => finishAnswer(), 17_000);
      expect(await exited).toEqual([0, null]);
      expect(await reply()).toMatchObject({ answer: "partial and done.", error: null });

      restarted = startMain(dataDir, await availablePort(), env);
      await restarted.listening;
      await until("the reply to settle", async () => (await reply())?.status === "completed");
      expect(await reply()).toMatchObject({ answer: "partial and done.", error: null });
      expect(requests.filter((request) => request === "POST /chat/completions")).toHaveLength(2);
    } finally {
      await main.stop();
      await restarted?.stop();
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
      await rm(dataDir, { recursive: true, force: true });
    }
  }, 120_000);
});
