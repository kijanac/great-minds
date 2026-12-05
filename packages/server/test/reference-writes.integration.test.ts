import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  compileIntents,
  searchIndex,
  sessions,
  sourceDocuments,
  userDocuments,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { bodyContentHash, fileContentHash } from "../src/platform/crypto.ts";
import { parseFrontmatter } from "../src/platform/markdown.ts";
import { sourceIdForKey } from "../src/sources/source-identity.ts";
import { mcpKey } from "./fixtures/web-session.ts";
import { ConversationTurnFixture, savedConversation } from "./fixtures/saved-conversation.ts";
import { openMcp } from "./fixtures/mcp.ts";
import { pdfDocument } from "./fixtures/pdf.ts";
import {
  decodeSessionId,
  id,
  currentState,
  currentFixture,
  runDb,
  readVaultFile,
  readUserFile,
  userFileExists,
  api,
  withLocalHttpServer,
  asRecord,
  asArray,
  countTable,
  useWriteEndpoints,
} from "./fixtures/write-endpoints.ts";

describe("personal reference writes", () => {
  useWriteEndpoints();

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
                d.select().from(sourceDocuments).where(eq(sourceDocuments.id, sourceId)),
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
});
