import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { replies, sessions, userDocuments, vaultMemberships } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { openMcp } from "./fixtures/mcp.ts";
import {
  uuid,
  sessionId,
  id,
  EX_STALE,
  EX_1,
  EX_ORIGIN_A,
  EX_ORIGIN_P,
  currentState,
  currentFixture,
  runDb,
  acceptReadReply,
  sessionPath,
  historyFile,
  writeSessionFixture,
  replyNode,
  rawApi,
  api,
  asRecord,
  asPage,
  itemRecords,
  asArray,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

describe("session reads", () => {
  useReadEndpoints();

  it("names existing conversations without changing the question, timestamp or BTW history", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const path = `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`;
    const before = asRecord((await api("GET", path, aliceToken)).body);
    const title = "Reading in groups";
    expect((await api("PATCH", path, bobToken, { title })).status).toBe(404);
    expect((await api("PATCH", path, aliceToken, { title: "  " })).status).toBe(422);
    expect((await api("PATCH", path, aliceToken, { title })).body).toEqual({ title });
    const after = asRecord((await api("GET", path, aliceToken)).body);
    expect(after.session).toEqual({ ...asRecord(before.session), title });
    expect(after.exchanges).toEqual(before.exchanges);
    for (const search of ["in groups", "study circles"]) {
      const page = await api(
        "GET",
        `/me/conversations?search=${encodeURIComponent(search)}`,
        aliceToken,
      );
      expect(itemRecords(asPage(page.body))).toContainEqual(
        expect.objectContaining({ id: id.sessionAliceMain, title }),
      );
    }
    const child = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceBtw}`,
      aliceToken,
    );
    expect(asRecord(child.body).session).toMatchObject({ origin_title: title });
  });

  it("lists sessions self-scoped to the caller with pagination and authz", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const sessions = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 5 });
    expect(sessions.map((session) => session.id)).toEqual([
      id.sessionMalformed,
      id.sessionNoMarkdown,
      id.sessionAliceMain,
      id.sessionAliceBtw,
      id.sessionAliceOlder,
    ]);
    expect(sessions[3]).toMatchObject({
      origin: {
        kind: "answer",
        session_id: id.sessionAliceMain,
        passage: { quote: "concrete passage" },
      },
      origin_title: "How should study circles use source material?",
    });
    expect(sessions[4]).toMatchObject({
      id: id.sessionAliceOlder,
      query: "Earlier organizing question",
      user_id: id.alice,
      created_at: "2026-07-06T08:00:00.000Z",
      updated_at: "2026-07-06T08:05:00.000Z",
      origin: null,
    });

    const secondPage = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions?limit=1&offset=1`,
      aliceToken,
    );
    expect(secondPage.status).toBe(200);
    expect(itemRecords(asPage(secondPage.body)).map((session) => session.id)).toEqual([
      id.sessionNoMarkdown,
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/sessions?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 5 },
    });

    const bobList = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, bobToken);
    expect(bobList.status).toBe(200);
    expect(asPage(bobList.body).pagination).toEqual({ limit: 50, offset: 0, total: 1 });
    expect(itemRecords(asPage(bobList.body)).map((session) => session.id)).toEqual([id.sessionBob]);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/sessions?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 5 },
    });

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/sessions?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/sessions`);
    expect(unauthenticated.status).toBe(401);

    const bobVaultList = await api("GET", `/vaults/${id.vaultBeta}/sessions`, bobToken);
    expect(bobVaultList.status).toBe(200);
    expect(asPage(bobVaultList.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 0, total: 0 },
    });
  });

  it("serves document conversations at their origin and lists anchored ones too", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const docPath = "refs/article.md";
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) =>
          d.insert(sessions).values([
            {
              id: sessionId("00000000-0000-4000-8000-00000000b007"),
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "What does the anchored claim mean?",
              origin: {
                kind: "document",
                doc_path: docPath,
                origin_scope: "personal",
                passage: {
                  quote: "anchored claim",
                  context: "The anchored paragraph.",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-10T08:00:00.000Z"),
              updatedAt: new Date("2026-07-10T08:10:00.000Z"),
            },
            {
              id: sessionId("00000000-0000-4000-8000-00000000b008"),
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "Doc-initiated conversation",
              origin: {
                kind: "document",
                doc_path: docPath,
                origin_scope: "personal",
                passage: null,
              },
              createdAt: new Date("2026-07-10T09:00:00.000Z"),
              updatedAt: new Date("2026-07-10T09:05:00.000Z"),
            },
            {
              id: sessionId("00000000-0000-4000-8000-00000000b009"),
              vaultId: id.vaultAlpha,
              userId: id.bob,
              query: "Bob's anchored thread",
              origin: {
                kind: "document",
                doc_path: docPath,
                origin_scope: "personal",
                passage: {
                  quote: "bob claim",
                  context: "",
                  section: null,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-10T10:00:00.000Z"),
              updatedAt: new Date("2026-07-10T10:05:00.000Z"),
            },
          ]),
        );
      }),
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b007.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000301",
          EX_ORIGIN_A,
          "What does the anchored claim mean?",
          "It anchors the discussion.",
          "2026-07-10T08:10:00.000Z",
        ),
      ],
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b008.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000302",
          EX_ORIGIN_P,
          "Doc-initiated conversation",
          "Plain conversation answer.",
          "2026-07-10T09:05:00.000Z",
        ),
      ],
    );
    await writeSessionFixture(
      id.vaultAlpha,
      "sessions/00000000-0000-4000-8000-00000000b009.jsonl",
      [
        replyNode(
          "00000000-0000-4000-8000-000000000303",
          "00000000-0000-4000-8000-000000000304",
          "Bob's anchored thread",
          "Private to Bob.",
          "2026-07-10T10:05:00.000Z",
        ),
      ],
    );

    const listed = await api("GET", `/vaults/${id.vaultAlpha}/sessions`, aliceToken);
    expect(listed.status).toBe(200);
    const listedIds = itemRecords(asPage(listed.body)).map((session) => session.id);
    expect(listedIds).toContain("00000000-0000-4000-8000-00000000b008");
    expect(listedIds).toContain("00000000-0000-4000-8000-00000000b007");
    expect(listedIds).not.toContain("00000000-0000-4000-8000-00000000b009");

    const byOrigin = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      aliceToken,
    );
    expect(byOrigin.status).toBe(200);
    const details = asArray(byOrigin.body).map(asRecord);
    expect(details.map((detail) => asRecord(detail.session).id)).toEqual([
      "00000000-0000-4000-8000-00000000b007",
      "00000000-0000-4000-8000-00000000b008",
    ]);
    expect(asRecord(details[0]?.session)).toMatchObject({
      id: sessionId("00000000-0000-4000-8000-00000000b007"),
      user_id: id.alice,
      created_at: "2026-07-10T08:00:00.000Z",
      origin: {
        kind: "document",
        doc_path: docPath,
        origin_scope: "personal",
        passage: {
          quote: "anchored claim",
          context: "The anchored paragraph.",
          section: null,
          occurrence: 1,
        },
      },
    });
    expect(
      asArray(details[0]?.exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([EX_ORIGIN_A]);
    expect(
      asArray(details[1]?.exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([EX_ORIGIN_P]);

    const bobOrigin = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      bobToken,
    );
    expect(bobOrigin.status).toBe(200);
    expect(asArray(bobOrigin.body).map((detail) => asRecord(asRecord(detail).session).id)).toEqual([
      "00000000-0000-4000-8000-00000000b009",
    ]);

    const otherPath = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent("refs/other.md")}`,
      aliceToken,
    );
    expect(otherPath.status).toBe(200);
    expect(otherPath.body).toEqual([]);

    const nonMember = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/by-origin?doc_path=${encodeURIComponent(docPath)}`,
      malloryToken,
    );
    expect(nonMember.status).toBe(403);
  });

  it("finds the owner's conversations across vaults without widening access", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const anchored = sessionId("00000000-0000-4000-8000-00000000b00a");
    const inBeta = sessionId("00000000-0000-4000-8000-00000000b00b");
    const anchoredExchange = "00000000-0000-4000-8000-00000000080b";
    const referenceId = uuid("00000000-0000-4000-8000-000000000901");
    const referencePath = `refs/workbook-${referenceId}.md`;
    const referenceFile = join(currentState().storageRoot, "users", id.alice, referencePath);
    await mkdir(dirname(referenceFile), { recursive: true });
    await writeFile(referenceFile, "---\nsource_type: document\n---\nA personal passage. ^p0\n");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) =>
          d.insert(userDocuments).values({
            id: referenceId,
            userId: id.alice,
            filePath: referencePath,
            fileHash: "reference-file",
            bodyHash: "reference-body",
            title: "Workbook reference",
            url: "https://example.com/workbook",
          }),
        );
        yield* db.account.write((d) =>
          d.insert(sessions).values([
            {
              id: anchored,
              vaultId: id.vaultAlpha,
              userId: id.alice,
              query: "What does the personal passage claim?",
              origin: {
                kind: "document",
                doc_path: referencePath,
                origin_scope: "personal",
                passage: {
                  quote: "personal passage",
                  context: "A personal passage.",
                  section: 0,
                  occurrence: 1,
                },
              },
              createdAt: new Date("2026-07-12T08:00:00.000Z"),
              updatedAt: new Date("2026-07-12T08:05:00.000Z"),
            },
            {
              id: inBeta,
              vaultId: id.vaultBeta,
              userId: id.alice,
              query: "What does the Beta source say?",
              origin: {
                kind: "document",
                doc_path: "raw/books/beta.md",
                origin_scope: "vault",
                passage: null,
              },
              createdAt: new Date("2026-07-11T08:00:00.000Z"),
              updatedAt: new Date("2026-07-11T08:05:00.000Z"),
            },
          ]),
        );
        yield* db.account.write((d) =>
          d.insert(replies).values([
            {
              id: uuid("00000000-0000-4000-8000-000000000321"),
              vaultId: id.vaultAlpha,
              userId: id.alice,
              sessionId: anchored,
              status: "completed",
              answer: "It claims something **private**.[^1] Then more detail follows here.",
              request: {},
            },
            {
              id: uuid("00000000-0000-4000-8000-000000000322"),
              vaultId: id.vaultBeta,
              userId: id.alice,
              sessionId: inBeta,
              status: "failed",
              answer: "A partial answer.",
              error: "Generation failed",
              request: {},
            },
          ]),
        );
      }),
    );
    await writeSessionFixture(id.vaultAlpha, `sessions/${anchored}.jsonl`, [
      replyNode(
        "00000000-0000-4000-8000-000000000311",
        anchoredExchange,
        "What does the personal passage claim?",
        "It claims something private.",
        "2026-07-12T08:05:00.000Z",
      ),
    ]);
    await writeSessionFixture(id.vaultBeta, `sessions/${inBeta}.jsonl`, [
      replyNode(
        "00000000-0000-4000-8000-000000000312",
        "00000000-0000-4000-8000-00000000080c",
        "What does the Beta source say?",
        "An answer drawn from Beta.",
        "2026-07-11T08:05:00.000Z",
      ),
    ]);
    const conversations = async (bearer?: string, query = "") => {
      const response = await api("GET", `/me/conversations${query}`, bearer);
      return {
        status: response.status,
        text: response.text,
        page: response.status === 200 ? asPage(response.body) : undefined,
      };
    };

    const found = await conversations(aliceToken);
    expect(found.page?.pagination).toEqual({ limit: 50, offset: 0, total: 7 });
    const [first, second] = itemRecords(found.page!);
    expect(first).toMatchObject({
      id: anchored,
      vault_id: id.vaultAlpha,
      vault_name: "Alpha Vault",
      user_id: id.alice,
      origin: {
        kind: "document",
        doc_path: referencePath,
        origin_scope: "personal",
        passage: { quote: "personal passage", section: 0, occurrence: 1 },
      },
      origin_title: "Workbook reference",
      answer_excerpt: "It claims something private. Then more detail follows here.",
    });
    expect(second).toMatchObject({
      id: inBeta,
      vault_id: id.vaultBeta,
      vault_name: "Beta Vault",
      origin_title: "Beta Source",
      answer_excerpt: null,
    });

    const reopened = await api(
      "GET",
      `/vaults/${first?.vault_id}/sessions/${anchored}`,
      aliceToken,
    );
    expect(reopened.status).toBe(200);
    expect(
      asArray(asRecord(reopened.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.exchange_id),
    ).toEqual([anchoredExchange]);
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/sessions/${anchored}`, aliceToken)).status,
    ).toBe(404);

    const references = await api("GET", "/me/refs", aliceToken);
    expect(itemRecords(asPage(references.body)).map((reference) => reference.id)).toEqual([
      referenceId,
    ]);
    const referencePage = `/me/refs/doc?path=${encodeURIComponent(referencePath)}`;
    expect((await api("GET", referencePage, aliceToken)).status).toBe(200);

    const bob = await conversations(bobToken);
    expect(itemRecords(bob.page!).map((session) => session.id)).toEqual([id.sessionBob]);
    expect(
      (await api("GET", `/vaults/${id.vaultAlpha}/sessions/${anchored}`, bobToken)).status,
    ).toBe(404);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      404,
    );
    expect((await api("GET", referencePage, bobToken)).status).toBe(404);
    expect((await conversations(malloryToken)).page).toEqual({
      items: [],
      pagination: { limit: 50, offset: 0, total: 0 },
    });
    expect((await conversations()).status).toBe(401);

    const created = await api("POST", "/auth/api-keys", aliceToken, {
      label: "alpha reader",
      vault_ids: [id.vaultAlpha],
      can_ask: false,
      can_change: false,
    });
    const scoped = await conversations(String(asRecord(created.body).raw_key));
    expect(scoped.page?.pagination.total).toBe(6);
    expect(itemRecords(scoped.page!).map((session) => session.vault_id)).not.toContain(
      id.vaultBeta,
    );

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vaultBeta)
          .write((d) =>
            d
              .delete(vaultMemberships)
              .where(eq(vaultMemberships.id, uuid("00000000-0000-4000-8000-000000000704"))),
          );
      }),
    );
    const afterLoss = await conversations(aliceToken);
    expect(afterLoss.page?.pagination.total).toBe(7);
    expect(itemRecords(afterLoss.page!).find((session) => session.id === inBeta)).toMatchObject({
      vault_id: id.vaultBeta,
      vault_name: "Beta Vault",
      origin: { kind: "document", doc_path: "raw/books/beta.md" },
      origin_title: "Beta Source",
    });
    expect(itemRecords(afterLoss.page!).find((session) => session.id === anchored)).toMatchObject({
      vault_name: "Alpha Vault",
    });
    const kept = await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, aliceToken);
    expect(kept.status).toBe(200);
    expect(asRecord(asRecord(kept.body).session)).toMatchObject({ origin_title: "Beta Source" });
    expect(
      asArray(asRecord(kept.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.answer),
    ).toEqual(["An answer drawn from Beta."]);
    const exported = await rawApi(
      "POST",
      `/vaults/${id.vaultBeta}/sessions/${inBeta}/export`,
      aliceToken,
      { format: "markdown" },
    );
    expect(exported.status).toBe(200);
    expect(await exported.text()).toContain("An answer drawn from Beta.");
    expect(
      (
        await api("POST", `/vaults/${id.vaultBeta}/replies`, aliceToken, {
          question: "A follow-up after losing access",
          reply_id: "00000000-0000-4000-8000-000000000321",
          exchange_id: "00000000-0000-4000-8000-000000000322",
          session: { kind: "existing", id: inBeta },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(
          "GET",
          `/vaults/${id.vaultBeta}/sessions/by-origin?doc_path=raw%2Fbooks%2Fbeta.md`,
          aliceToken,
        )
      ).status,
    ).toBe(403);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions`, aliceToken)).status).toBe(403);
    expect(
      (await api("POST", "/shares", aliceToken, { subject_kind: "session", subject_id: inBeta }))
        .status,
    ).toBe(404);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      404,
    );
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/sessions/${id.sessionBob}`, aliceToken)).status,
    ).toBe(403);
    const scopedAfterLoss = await api(
      "GET",
      `/vaults/${id.vaultBeta}/sessions/${inBeta}`,
      String(asRecord(created.body).raw_key),
    );
    expect(scopedAfterLoss.status).toBe(403);
    expect(
      (await api("GET", `/vaults/${id.vaultBeta}/doc?path=raw%2Fbooks%2Fbeta.md`, aliceToken))
        .status,
    ).toBe(403);
    expect(await readFile(historyFile(inBeta), "utf8")).toContain("An answer drawn from Beta.");
    expect((await conversations(aliceToken, "?limit=1&offset=0")).page?.items).toHaveLength(1);
    expect((await conversations(aliceToken, "?limit=201")).status).toBe(422);
    const searched = async (search: string, bearer = aliceToken) =>
      itemRecords(
        (await conversations(bearer, `?limit=50&offset=0&search=${encodeURIComponent(search)}`))
          .page!,
      ).map((session) => session.id);
    expect(await searched("PERSONAL PASSAGE")).toEqual([anchored]);
    expect(await searched("beta source say")).toEqual([inBeta]);
    expect(await searched("  study circles ")).toEqual([id.sessionAliceMain]);
    expect(await searched("concrete passage")).toEqual([id.sessionAliceBtw]);
    expect(await searched("no such conversation")).toEqual([]);
    expect(await searched("%")).toEqual([]);
    expect(await searched("personal passage", bobToken)).toEqual([]);
    expect(
      (await conversations(aliceToken, "?limit=1&offset=0&search=passage")).page?.pagination,
    ).toMatchObject({ limit: 1, total: 2 });
    expect((await conversations(aliceToken, `?search=${"x".repeat(201)}`)).status).toBe(422);

    expect((await api("DELETE", `/vaults/${id.vaultBeta}`, bobToken)).status).toBe(204);
    const afterDeletion = await conversations(aliceToken);
    expect(afterDeletion.page?.pagination.total).toBe(7);
    expect(itemRecords(afterDeletion.page!).find((session) => session.id === inBeta)).toMatchObject(
      { vault_id: id.vaultBeta, vault_name: null, origin_title: null },
    );
    const outlived = await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, aliceToken);
    expect(outlived.status).toBe(200);
    expect(
      asArray(asRecord(outlived.body).exchanges)
        .map(asRecord)
        .map((exchange) => exchange.answer),
    ).toEqual(["An answer drawn from Beta."]);
    expect(await readFile(historyFile(inBeta), "utf8")).toContain("An answer drawn from Beta.");
    expect(
      (
        await api("POST", `/vaults/${id.vaultBeta}/replies`, aliceToken, {
          question: "A follow-up after the vault is gone",
          reply_id: "00000000-0000-4000-8000-000000000323",
          exchange_id: "00000000-0000-4000-8000-000000000324",
          session: { kind: "existing", id: inBeta },
        })
      ).status,
    ).toBe(403);
    expect((await api("GET", `/vaults/${id.vaultBeta}/sessions/${inBeta}`, bobToken)).status).toBe(
      403,
    );
  });

  it("deletes an owned conversation with its notes, history files and share links, and nothing else", async () => {
    const { aliceToken, bobToken, malloryToken, aliceApiKey: rawKey } = currentFixture();
    const remove = (session: string, bearer?: string) =>
      api("DELETE", `/me/conversations/${session}`, bearer);
    const shared = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: id.sessionAliceMain,
    });
    expect(shared.status).toBe(201);
    const token = String(asRecord(shared.body).token);
    expect((await api("GET", `/public/shares/${token}`)).status).toBe(200);
    const files = [id.sessionAliceMain, id.sessionAliceBtw, id.sessionAliceOlder, id.sessionBob];
    const present = () =>
      Promise.all(
        files.map((session) =>
          readFile(
            session === id.sessionBob
              ? join(
                  currentState().storageRoot,
                  "users",
                  id.bob,
                  "conversations",
                  `${session}.jsonl`,
                )
              : historyFile(session),
          ).then(
            () => true,
            () => false,
          ),
        ),
      );
    expect(await present()).toEqual([true, true, true, true]);

    expect((await remove(id.sessionAliceMain)).status).toBe(401);
    expect((await remove(id.sessionAliceMain, bobToken)).status).toBe(404);
    expect((await remove(id.sessionAliceMain, malloryToken)).status).toBe(404);
    expect((await remove("00000000-0000-4000-8000-00000000b0ff", aliceToken)).status).toBe(404);
    expect((await remove("not-a-session", aliceToken)).status).toBe(422);
    const readOnly = await api("POST", "/auth/api-keys", aliceToken, {
      label: "reader",
      can_ask: false,
      can_change: false,
    });
    expect(
      (await remove(id.sessionAliceMain, String(asRecord(readOnly.body).raw_key))).status,
    ).toBe(403);
    const elsewhere = await api("POST", "/auth/api-keys", aliceToken, {
      label: "beta only",
      vault_ids: [id.vaultBeta],
    });
    expect(
      (await remove(id.sessionAliceMain, String(asRecord(elsewhere.body).raw_key))).status,
    ).toBe(403);
    expect(await present()).toEqual([true, true, true, true]);

    const { accepted } = await acceptReadReply();
    const busy = await remove(id.sessionAliceMain, aliceToken);
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({
      detail: "Stop the reply in progress before deleting this conversation",
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account.write((d) => d.delete(replies).where(eq(replies.id, accepted.reply_id)));
      }),
    );

    const mcp = await openMcp(currentState().started.url, rawKey);
    const listedByTool = asRecord(
      asRecord((await mcp.call("list_conversations", { search: "study circles" })).result)
        .structuredContent,
    );
    expect(listedByTool).toEqual(
      (await api("GET", "/me/conversations?limit=50&offset=0&search=study%20circles", aliceToken))
        .body,
    );
    expect(itemRecords(asPage(listedByTool)).map((session) => session.id)).toEqual([
      id.sessionAliceMain,
    ]);
    const removedByTool = asRecord(
      (await mcp.call("delete_conversation", { session_id: id.sessionAliceOlder })).result,
    );
    expect(removedByTool.structuredContent).toEqual({ session_id: id.sessionAliceOlder });
    expect(
      asRecord((await mcp.call("delete_conversation", { session_id: id.sessionAliceOlder })).result)
        .isError,
    ).toBe(true);
    expect((await remove(id.sessionAliceMain, rawKey)).status).toBe(204);
    expect(await present()).toEqual([false, false, false, true]);
    expect((await api("GET", sessionPath(), aliceToken)).status).toBe(404);
    expect((await api("GET", sessionPath(id.sessionAliceBtw), aliceToken)).status).toBe(404);
    expect((await api("GET", `/public/shares/${token}`)).status).toBe(404);
    const remaining = itemRecords(
      asPage((await api("GET", "/me/conversations", aliceToken)).body),
    ).map((session) => session.id);
    expect(remaining).not.toContain(id.sessionAliceMain);
    expect(remaining).not.toContain(id.sessionAliceBtw);
    expect(remaining).not.toContain(id.sessionAliceOlder);
    expect(remaining).toContain(id.sessionNoMarkdown);
    expect((await api("GET", sessionPath(id.sessionBob), bobToken)).status).toBe(200);
    expect((await remove(id.sessionAliceMain, aliceToken)).status).toBe(404);
  });

  it("rejects markdown reads of another member's session", async () => {
    const { bobToken } = currentFixture();
    const markdown = await api(
      "POST",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}/export`,
      bobToken,
      { format: "markdown" },
    );
    expect(markdown.status).toBe(404);
    expect(markdown.body).toMatchObject({ detail: "Session not found" });
  });

  it("replays sessions from JSONL with owner-only access and path-safe ids", async () => {
    const { aliceToken, bobToken, malloryToken } = currentFixture();
    const replay = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/sessions/${id.sessionAliceMain}`,
      aliceToken,
    );
    expect(replay.status).toBe(200);
    const body = asRecord(replay.body);
    expect(body.availability).toBe("available");
    const exchanges = asArray(body.exchanges).map(asRecord);
    expect(exchanges).toHaveLength(2);
    expect(exchanges.map((exchange) => exchange.exchange_id)).not.toContain(EX_STALE);
    expect(body.session).toMatchObject({
      id: id.sessionAliceMain,
      query: "How should study circles use source material?",
      user_id: id.alice,
      origin: {
        kind: "document",
        doc_path: "wiki/alpha-practice.md",
        passage: {
          quote: "alpha-anchor",
          context: "Alpha paragraph",
          section: null,
          occurrence: 1,
        },
      },
    });
    const sources = asArray(exchanges[0]?.sources).map(asRecord);
    expect(sources.map((source) => source.type)).toEqual([
      "article",
      "raw",
      "search",
      "query",
      "links",
    ]);
    expect(sources[2]).toMatchObject({
      label: "Search: pedagogy",
      type: "search",
      thinking: null,
      scope: null,
    });
    const threads = asArray(body.threads).map(asRecord);
    expect(threads).toHaveLength(1);
    expect(threads[0]?.session).toMatchObject({
      id: id.sessionAliceBtw,
      origin: { kind: "answer", exchange_id: EX_1, passage: { quote: "concrete passage" } },
      origin_title: "How should study circles use source material?",
    });
    expect(asArray(threads[0]?.exchanges)).toHaveLength(2);

    for (const [token, sessionId, status] of [
      [bobToken, id.sessionAliceMain, 404],
      [aliceToken, id.sessionBob, 404],
      [malloryToken, id.sessionAliceMain, 403],
      [aliceToken, "00000000-0000-4000-8000-00000000b0ff", 404],
      [aliceToken, encodeURIComponent("s-2\\.."), 422],
      [aliceToken, "s-2", 422],
      [undefined, id.sessionAliceMain, 401],
    ] as const) {
      const denied = await api("GET", `/vaults/${id.vaultAlpha}/sessions/${sessionId}`, token);
      expect(denied.status).toBe(status);
      expect(denied.body).not.toHaveProperty("exchanges");
    }
  });
});
