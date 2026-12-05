import { readFile, rm } from "node:fs/promises";
import { replies, sessions, vaults } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { SessionResponse } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { HistorySettlementWrite } from "../src/conversations/history/schema.ts";
import { ReplySettlement } from "../src/conversations/history/settlement.ts";
import { HistoryStore } from "../src/conversations/history/store.ts";
import { completion } from "./fixtures/conversation-history.ts";
import {
  id,
  probe,
  currentFixture,
  runDb,
  acceptReadReply,
  sessionPath,
  historyFile,
  updateReadReply,
  writeVaultFile,
  rawApi,
  api,
  asRecord,
  asArray,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

describe("conversation history reads", () => {
  useReadEndpoints();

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
      probe.afterHistoryRead = () => {
        probe.afterHistoryRead = undefined;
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
    probe.afterHistoryRead = (address) => {
      if (address.session_id !== id.sessionAliceBtw) return Effect.void;
      probe.afterHistoryRead = undefined;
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
    probe.afterHistoryRead = (address) => {
      if (address.session_id !== accepted.session_id) return Effect.void;
      probe.afterHistoryRead = undefined;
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
});
