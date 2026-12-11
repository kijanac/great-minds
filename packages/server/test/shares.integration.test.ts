import { randomUUID } from "node:crypto";

import { sessions, shares, userDocuments } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { CreateReplyRequest, type SessionId } from "@great-minds/domain";
import { seedConversationReply } from "../scripts/lib/seed-conversation.ts";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { ConversationTurnFixture, savedConversation } from "./fixtures/saved-conversation.ts";
import {
  id,
  decodeUuid,
  decodeSessionId,
  currentFixture,
  runDb,
  api,
  withLocalHttpServer,
  asRecord,
  useWriteEndpoints,
} from "./fixtures/write-endpoints.ts";

const EX_ANN_1 = decodeUuid("00000000-0000-4000-8000-000000000801");
const EX_ANN_2 = decodeUuid("00000000-0000-4000-8000-000000000802");

const sessionRow = (sessionId: SessionId) =>
  runDb(
    Effect.flatMap(testDb, (db) =>
      db.account.query((d) => d.select().from(sessions).where(eq(sessions.id, sessionId))),
    ),
  ).then((rows) => rows[0]!);

const createSession = (
  idempotencyKey: string,
  query: string,
  answer: string,
  content: Omit<Parameters<typeof seedConversationReply>[3], "answer"> = {},
) =>
  runDb(
    Effect.gen(function* () {
      const response = yield* seedConversationReply(
        id.alice,
        id.vault,
        Schema.decodeUnknownSync(CreateReplyRequest)({
          reply_id: randomUUID(),
          exchange_id: randomUUID(),
          question: query,
          session: { kind: "new", idempotency_key: idempotencyKey },
        }),
        { answer, ...content },
      );
      return response.session_id;
    }),
  );

describe("share links", () => {
  useWriteEndpoints();

  it("creates a session share and resolves it to the rendered session without auth", async () => {
    const { aliceToken } = currentFixture();
    const sessionId = await createSession("share-session-key", "Share me?", "Shared answer.");

    const share = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    expect(share.status).toBe(201);
    const shareBody = asRecord(share.body);
    const createdShare = shareBody;
    expect(createdShare).toMatchObject({
      subject_kind: "session",
      subject_id: sessionId,
      created_by: id.alice,
      include_annotations: true,
      revoked_at: null,
    });
    const token = String(createdShare.token);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const listed = await api("GET", "/shares", aliceToken);
    expect(listed.status).toBe(200);
    const listedItems = listed.body as ReadonlyArray<Record<string, unknown>>;
    expect(listedItems).toHaveLength(1);
    expect(listedItems[0]).toMatchObject({ id: createdShare.id, token });

    const resolved = await api("GET", `/public/shares/${token}`);
    expect(resolved.status).toBe(200);
    expect(resolved.body).toEqual({
      subject_kind: "session",
      title: "Share me?",
      markdown: "# Share me?\n\nShared answer.\n",
      reading: {
        turns: [
          {
            query: "Share me?",
            anchor: "share-me",
            answer: "Shared answer.\n",
            status: "completed",
            sources: [],
          },
        ],
        notes_anchor: null,
        requires_vault: false,
      },
      created_at: (await sessionRow(sessionId)).createdAt.toISOString(),
    });
    expect(resolved.headers.get("x-robots-tag")).toBe("noindex");
    expect(resolved.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("resolves saved research on a session link without publishing context or document addresses", async () => {
    const { aliceToken } = currentFixture();
    const readPath = "raw/commission-ledger.md";
    const otherPath = "raw/restricted/working-notes.md";
    const documentId = decodeUuid("00000000-0000-4000-8000-000000000910");
    const query = "How were readings entered?";
    const answer = `The ledger records each reading [in order](${readPath}#^p2).`;
    const sessionId = await createSession("share-research-key", query, answer, {
      sources: [
        {
          type: "search",
          label: "daily readings",
          scope: "kb",
          title: "Working Notes",
          path: otherPath,
          document_id: null,
          thinking: "I’ll compare the notes with the ledger.",
          round: 1,
          results: 2,
          hits: [{ path: otherPath, title: "Working Notes", chunks: [1, 4] }],
        },
        {
          type: "raw",
          label: readPath,
          scope: null,
          title: "Commission Ledger",
          path: null,
          document_id: documentId,
          thinking: null,
          round: 2,
          chunks: 8,
          ranges: [{ start: 2, end: 4 }],
        },
      ],
      messages: [
        { role: "system", content: "INTERNAL_SYSTEM_PROMPT" },
        { role: "user", content: query },
        { role: "assistant", content: answer, reasoning_content: "PROVIDER_REASONING" },
      ],
    });
    const share = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    expect(share.status).toBe(201);
    const resolved = await api("GET", `/public/shares/${String(asRecord(share.body).token)}`);
    expect(resolved.status).toBe(200);
    const detail = asRecord(resolved.body);
    expect(detail.markdown).toContain("The ledger records each reading");
    expect(detail.reading).toMatchObject({
      turns: [
        {
          query,
          status: "completed",
          sources: [
            {
              type: "search",
              label: "daily readings",
              path: "document-1",
              thinking: "I’ll compare the notes with the ledger.",
              hits: [{ path: "document-1", title: "Working Notes", chunks: [1, 4] }],
            },
            {
              type: "raw",
              label: "document-2",
              title: "Commission Ledger",
              document_id: null,
              ranges: [{ start: 2, end: 4 }],
              cited: [2],
            },
          ],
        },
      ],
    });
    const wire = JSON.stringify(resolved.body);
    for (const hidden of [otherPath, documentId, "INTERNAL_SYSTEM_PROMPT", "PROVIDER_REASONING"])
      expect(wire).not.toContain(hidden);
    expect((await api("GET", `/vaults/${id.vault}/raw/sources/${documentId}`)).status).toBe(401);
  });

  it("creates a reference share and resolves title, origin, and markdown", async () => {
    const { aliceToken } = currentFixture();
    await withLocalHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          '<html><head><title>Shared Article</title><meta name="author" content="Ada Lovelace"><meta property="article:published_time" content="2024-03-01"></head><body><article><p>First shared paragraph.</p><p>Second shared paragraph.</p></article></body></html>',
        );
      },
      async (origin) => {
        const reference = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(reference.status).toBe(201);
        const referenceId = decodeUuid(asRecord(reference.body).id);

        const annotated = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
          include_annotations: true,
        });
        expect(annotated.status).toBe(201);
        const annotatedShare = asRecord(annotated.body);
        expect(annotatedShare).toMatchObject({
          subject_kind: "reference",
          subject_id: referenceId,
          include_annotations: true,
        });
        const annotatedResolved = await api(
          "GET",
          `/public/shares/${String(annotatedShare.token)}`,
        );
        expect(annotatedResolved.status).toBe(200);
        expect(annotatedResolved.body).toMatchObject({
          subject_kind: "reference",
          title: "Shared Article",
          origin: new URL(origin).host,
          author: "Ada Lovelace",
          published: "2024-03-01",
        });
        const annotatedMarkdown = String(asRecord(annotatedResolved.body).markdown);
        expect(annotatedMarkdown).toContain("First shared paragraph. ^p0");
        expect(annotatedMarkdown).toContain("Second shared paragraph. ^p1");

        const referenceRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db.account.query((d) =>
              d.select().from(userDocuments).where(eq(userDocuments.id, referenceId)),
            );
          }),
        );
        expect(referenceRows).toHaveLength(1);
        expect(asRecord(annotatedResolved.body).created_at).toBe(
          referenceRows[0]!.createdAt.toISOString(),
        );

        // Flag omitted at create defaults to include_annotations: true, so
        // this reuses the annotated share instead of flipping it off.
        const plain = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
        });
        expect(plain.status).toBe(201);
        const plainShare = asRecord(plain.body);
        expect(plainShare.token).toBe(annotatedShare.token);
        expect(plainShare.include_annotations).toBe(true);
        const plainResolved = await api("GET", `/public/shares/${String(plainShare.token)}`);
        expect(plainResolved.status).toBe(200);
        const plainMarkdown = String(asRecord(plainResolved.body).markdown);
        expect(plainMarkdown).toContain("First shared paragraph. ^p0");
        expect(asRecord(plainResolved.body).annotations).toEqual([]);

        // An explicit false flips the flag and strips the anchors.
        const stripped = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
          include_annotations: false,
        });
        expect(stripped.status).toBe(201);
        const strippedShare = asRecord(stripped.body);
        expect(strippedShare.token).toBe(annotatedShare.token);
        expect(strippedShare.include_annotations).toBe(false);
        const strippedResolved = await api("GET", `/public/shares/${String(strippedShare.token)}`);
        expect(strippedResolved.status).toBe(200);
        const strippedMarkdown = String(asRecord(strippedResolved.body).markdown);
        expect(strippedMarkdown).toContain("First shared paragraph.");
        expect(strippedMarkdown).not.toMatch(/\^p\d/);
      },
    );
  });

  it("reflects reference renames in share resolution", async () => {
    const { aliceToken } = currentFixture();
    await withLocalHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          "<html><head><title>Renameable Share</title></head><body><article><p>First renameable paragraph.</p><p>Second renameable paragraph.</p></article></body></html>",
        );
      },
      async (origin) => {
        const reference = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(reference.status).toBe(201);
        const referenceId = String(asRecord(reference.body).id);

        const share = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
        });
        expect(share.status).toBe(201);
        const token = String(asRecord(share.body).token);

        const before = await api("GET", `/public/shares/${token}`);
        expect(before.status).toBe(200);
        expect(asRecord(before.body).title).toBe("Renameable Share");

        const renamed = await api("PATCH", `/me/refs/${referenceId}`, aliceToken, {
          title: "Renamed Share Title",
        });
        expect(renamed.status).toBe(200);

        const after = await api("GET", `/public/shares/${token}`);
        expect(after.status).toBe(200);
        expect(asRecord(after.body)).toMatchObject({
          subject_kind: "reference",
          title: "Renamed Share Title",
          origin: new URL(origin).host,
        });

        const cleared = await api("PATCH", `/me/refs/${referenceId}`, aliceToken, { title: "  " });
        expect(cleared.status).toBe(200);
        const clearedResolve = await api("GET", `/public/shares/${token}`);
        expect(clearedResolve.status).toBe(200);
        expect(asRecord(clearedResolve.body).title).toBeNull();
      },
    );
  });

  it("resolves reference shares with anchored annotation threads when include_annotations is true", async () => {
    const { aliceToken } = currentFixture();
    await withLocalHttpServer(
      (_request, response) => {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(
          "<html><head><title>Annotated Article</title></head><body><article><p>Annotated first paragraph with enough words to extract.</p><p>Annotated second paragraph.</p></article></body></html>",
        );
      },
      async (origin) => {
        const reference = await api("POST", "/me/refs", aliceToken, {
          url: `${origin}/article`,
        });
        expect(reference.status).toBe(201);
        const referenceId = decodeUuid(asRecord(reference.body).id);

        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db.account.write((d) =>
              d.insert(sessions).values({
                id: decodeSessionId("00000000-0000-4000-8000-00000000d001"),
                vaultId: id.vault,
                userId: id.alice,
                query: "What does the quote mean?",
                origin: {
                  kind: "document",
                  doc_path: Schema.decodeUnknownSync(Schema.String)(
                    asRecord(reference.body).file_path,
                  ),
                  origin_scope: "personal",
                  passage: {
                    quote: "Annotated first paragraph with enough words to extract.",
                    context: "Annotated first paragraph with enough words to extract.",
                    section: 0,
                    occurrence: 1,
                  },
                },
                createdAt: new Date("2026-07-11T09:00:00.000Z"),
                updatedAt: new Date("2026-07-11T09:05:00.000Z"),
              }),
            );
          }),
        );
        await runDb(
          savedConversation(
            id.vault,
            decodeSessionId("00000000-0000-4000-8000-00000000d001"),
            Schema.decodeUnknownSync(Schema.NonEmptyArray(ConversationTurnFixture))([
              {
                replyId: "00000000-0000-4000-8000-000000000711",
                exchangeId: EX_ANN_1,
                question: "What does the quote mean?",
                answer: "The quote anchors the first claim.",
                timestamp: "2026-07-11T09:05:00.000Z",
                sources: [
                  {
                    type: "search",
                    label: "secret source",
                    document_id: null,
                    title: null,
                    scope: "kb",
                    path: null,
                    thinking: "internal reasoning",
                  },
                ],
              },
              {
                replyId: "00000000-0000-4000-8000-000000000712",
                exchangeId: EX_ANN_2,
                parentReplyId: "00000000-0000-4000-8000-000000000711",
                question: "How should organizers use it?",
                answer: "Use it to open the discussion.",
                timestamp: "2026-07-11T09:06:00.000Z",
              },
            ]),
          ),
        );

        // Flag omitted at create defaults to include_annotations: true.
        const share = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
        });
        expect(share.status).toBe(201);
        expect(asRecord(share.body)).toMatchObject({
          include_annotations: true,
        });
        const token = String(asRecord(share.body).token);

        const resolved = await api("GET", `/public/shares/${token}`);
        expect(resolved.status).toBe(200);
        expect(asRecord(resolved.body).annotations).toEqual([
          {
            passage: {
              quote: "Annotated first paragraph with enough words to extract.",
              context: "Annotated first paragraph with enough words to extract.",
              section: 0,
              occurrence: 1,
            },
            exchanges: [
              {
                query: "What does the quote mean?",
                answer: "The quote anchors the first claim.",
              },
              {
                query: "How should organizers use it?",
                answer: "Use it to open the discussion.",
              },
            ],
            created_at: "2026-07-11T09:00:00.000Z",
          },
        ]);
        // Thinking blocks and sources are stripped from shared annotations.
        const resolvedJson = JSON.stringify(resolved.body);
        expect(resolvedJson).not.toContain("secret source");
        expect(resolvedJson).not.toContain("internal reasoning");

        // Explicit false hides the annotations and strips the anchors.
        const plain = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
          include_annotations: false,
        });
        expect(plain.status).toBe(201);
        expect(asRecord(plain.body).include_annotations).toBe(false);
        const plainResolved = await api(
          "GET",
          `/public/shares/${String(asRecord(plain.body).token)}`,
        );
        expect(plainResolved.status).toBe(200);
        expect(asRecord(plainResolved.body).annotations).toEqual([]);

        // Flag omitted again flips back to the include_annotations: true default.
        const again = await api("POST", "/shares", aliceToken, {
          subject_kind: "reference",
          subject_id: referenceId,
        });
        expect(again.status).toBe(201);
        expect(asRecord(again.body).include_annotations).toBe(true);
        const againResolved = await api(
          "GET",
          `/public/shares/${String(asRecord(again.body).token)}`,
        );
        expect(asRecord(againResolved.body).annotations).toHaveLength(1);
      },
    );
  });

  it("returns the identical 404 for unknown and revoked tokens", async () => {
    const { aliceToken } = currentFixture();
    const sessionId = await createSession("share-404-key", "Gone?", "Vanished.");

    const revokedShare = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    const revokedId = String(asRecord(revokedShare.body).id);
    const revokedToken = String(asRecord(revokedShare.body).token);
    const revoked = await api("DELETE", `/shares/${revokedId}`, aliceToken);
    expect(revoked.status).toBe(204);

    const unknown = await api("GET", "/public/shares/not-a-real-token");
    const revokedResolved = await api("GET", `/public/shares/${revokedToken}`);
    expect(unknown.status).toBe(404);
    expect(revokedResolved.status).toBe(404);
    expect(revokedResolved.body).toMatchObject({ detail: "Share not found" });
    expect(unknown.body).toEqual(revokedResolved.body);
  });

  it("stores the plaintext token in the database", async () => {
    const { aliceToken } = currentFixture();
    const sessionId = await createSession("share-token-key", "Token me?", "Token.");
    const share = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    const token = String(asRecord(share.body).token);

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(shares)).pipe(Effect.orDie);
      }),
    );
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.token).toBe(token);
    expect(row.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(row)).toContain(token);
  });

  it("returns the same token when a share already exists for the subject", async () => {
    const { aliceToken } = currentFixture();
    const subjectId = await createSession("share-once-key", "Once?", "Once.");

    const first = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: subjectId,
    });
    expect(first.status).toBe(201);
    const firstToken = String(asRecord(first.body).token);

    const second = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: subjectId,
    });
    expect(second.status).toBe(201);
    expect(String(asRecord(second.body).token)).toBe(firstToken);

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) => d.select().from(shares)).pipe(Effect.orDie);
      }),
    );
    expect(rows).toHaveLength(1);
  });

  it("mints a fresh token after revoke and create", async () => {
    const { aliceToken } = currentFixture();
    const subjectId = await createSession("share-rotate-key", "Rotate?", "Rotate.");

    const first = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: subjectId,
    });
    const firstShare = asRecord(first.body);
    const firstToken = String(firstShare.token);
    const revoked = await api("DELETE", `/shares/${String(firstShare.id)}`, aliceToken);
    expect(revoked.status).toBe(204);

    const second = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: subjectId,
    });
    expect(second.status).toBe(201);
    const secondToken = String(asRecord(second.body).token);
    expect(secondToken).not.toBe(firstToken);
    expect(secondToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("rejects API-key authentication on share creation", async () => {
    const { aliceToken } = currentFixture();
    const keyCreate = await api("POST", "/auth/api-keys", aliceToken, {
      label: "share-test",
    });
    expect(keyCreate.status).toBe(201);
    const rawKey = String(asRecord(keyCreate.body).raw_key);

    const sessionId = await createSession("share-apikey-key", "Keyed?", "Denied.");
    const rejected = await api("POST", "/shares", rawKey, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    expect(rejected.status).toBe(403);
    expect(rejected.body).toMatchObject({
      detail: "API keys can't do this. Sign in to Great Minds in a browser instead.",
    });
  });

  it("lets only the owner revoke a share", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const sessionId = await createSession("share-revoke-key", "Revoke?", "Later.");
    const share = await api("POST", "/shares", aliceToken, {
      subject_kind: "session",
      subject_id: sessionId,
    });
    const shareId = decodeUuid(asRecord(share.body).id);

    const nonOwner = await api("DELETE", `/shares/${shareId}`, bobToken);
    expect(nonOwner.status).toBe(404);
    expect(nonOwner.body).toMatchObject({ detail: "Share not found" });

    const missing = await api("DELETE", "/shares/00000000-0000-4000-8000-000000019999", aliceToken);
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ detail: "Share not found" });

    const owner = await api("DELETE", `/shares/${shareId}`, aliceToken);
    expect(owner.status).toBe(204);
    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account.query((d) =>
          d.select({ revokedAt: shares.revokedAt }).from(shares).where(eq(shares.id, shareId)),
        );
      }),
    );
    expect(rows[0]?.revokedAt).not.toBeNull();
  });
});
