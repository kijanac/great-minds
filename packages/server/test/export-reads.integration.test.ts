import { readFile, writeFile } from "node:fs/promises";
import { SessionResponse } from "@great-minds/domain";
import { Deferred, Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { openMcp } from "./fixtures/mcp.ts";
import {
  id,
  probe,
  currentState,
  currentFixture,
  acceptReadReply,
  sessionPath,
  historyFile,
  rawApi,
  api,
  asRecord,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

describe("conversation export reads", () => {
  useReadEndpoints();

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
    probe.pdfWait = waiting;
    const abort = new AbortController();
    const cancelled = expect(
      rawApi("POST", `${path}/export`, aliceToken, { format: "pdf" }, abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    await Effect.runPromise(Deferred.await(waiting.started));
    abort.abort();
    await cancelled;
    await Effect.runPromise(Deferred.await(waiting.interrupted));
    probe.pdfWait = null;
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
    expect(probe.pdfRenders).toBe(2);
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
    expect(probe.pdfRenders).toBe(1);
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
    expect(probe.pdfRenders).toBe(0);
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
    expect(probe.pdfRenders).toBe(2);
  });
});
