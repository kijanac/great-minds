import { randomUUID } from "node:crypto";
import { apiKeys, users } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Email } from "@great-minds/domain";
import { and, eq, ne } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { AuthService } from "../src/accounts/auth.ts";
import { openMcp, readMcpResponse as messageOf } from "./fixtures/mcp.ts";
import { authHeaders } from "./fixtures/web-session.ts";
import {
  initialTime,
  currentState,
  runDb,
  api,
  asRecord,
  asString,
  uuid,
  asArray,
  firstRow,
  signIn,
  userByEmail,
  browser,
  form,
  useAuth,
  elapse,
} from "./fixtures/auth.ts";

describe("API keys and signed-in clients", () => {
  useAuth();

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
      body: JSON.stringify({ approve: true, can_ask: true, can_change: true }),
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

    const plain = (await start("tablet")).body;
    const reader = browser();
    const entered3 = await reader.go(`${oauth}/device?user_code=${String(plain.user_code)}`);
    const handoff3 = await reader.submit(
      `${oauth}/device`,
      await reader.submit(`${oauth}/device`, entered3),
    );
    const uid3 =
      /\/v1\/auth\/oauth\/([^/?]+)/.exec(handoff3.headers.get("location") ?? "")?.[1] ?? "";
    const untouched = await reader.go(`${base}/v1/auth/oauth/${uid3}/decision`, {
      method: "POST",
      headers: { ...asUser, "content-type": "application/json" },
      body: JSON.stringify({ approve: true }),
    });
    const settled = await reader.go(String(asRecord(await untouched.json()).redirect_to));
    expect(settled.headers.get("location")).toBe("http://localhost:5173/cli?status=approved");
    const readOnly = String((await poll(String(plain.device_code))).body.access_token);
    expect((await api("GET", "/vaults", undefined, readOnly)).status).toBe(200);
    expect((await api("GET", "/auth/connections", undefined, pair)).body).toEqual([
      expect.objectContaining({ computer: "tablet", can_ask: false, can_change: false }),
    ]);
    const limited = await openMcp(base, readOnly);
    expect(
      (await limited.call("save_reference", { url: "https://example.com/" })).error,
    ).toMatchObject({ message: "This app's sign-in can't add documents or make changes." });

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
            scope: "read ask change offline_access",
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
      scope: "read ask change",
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
      can_change: true,
    });
    const decided = await go(`${base}/v1/auth/oauth/${uid}/decision`, {
      method: "POST",
      headers: { ...asUser, "content-type": "application/json" },
      body: JSON.stringify({ approve: true, can_ask: true }),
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
    const initialized = asRecord((await messageOf(opened)).result);
    expect(initialized.protocolVersion).toBe("2025-06-18");
    expect(initialized.instructions).toContain("read_vault_config");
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
      "read_vault_config",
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

    const before = Date.now();
    const shortLived = await create({
      label: "short",
      expires_at: new Date(before + 5 * 60 * 1000).toISOString(),
    });
    const shortKey = asString(shortLived.raw_key, "short key");
    expect((await api("GET", "/vaults", undefined, shortKey)).status).toBe(200);
    const listed = asArray((await api("GET", "/auth/api-keys", undefined, pair)).body);
    const used = listed.map(asRecord).find((key) => key.id === shortLived.id);
    expect(Date.parse(String(used?.last_used_at))).toBeGreaterThanOrEqual(before);
    await elapse(6 * 60 * 1000);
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
        return yield* db.account.query((d) =>
          d
            .select()
            .from(apiKeys)
            .where(
              and(
                eq(apiKeys.id, firstKeyId),
                ne(apiKeys.keyHash, asString(firstKey.raw_key, "raw key")),
              ),
            ),
        );
      }),
    );
    expect(keyRows).toHaveLength(1);
  });
});
