import { sourceDocuments } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { seedSources } from "./fixtures/source-documents.ts";
import {
  uuid,
  id,
  type ApiResponse,
  currentFixture,
  runDb,
  writeVaultFile,
  api,
  asPage,
  itemRecords,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

describe("source reads", () => {
  useReadEndpoints();

  it("pages every source exactly once when a bulk import gives sources tied timestamps", async () => {
    const { aliceToken } = currentFixture();
    const sources = Array.from({ length: 137 }, (_, index) => ({
      id: uuid(`11111111-0000-4000-8000-${index.toString(16).padStart(12, "0")}`),
      vaultId: id.vaultAlpha,
      filePath: `raw/docs/page-${index}.md`,
      fileHash: `file-${index}`,
      bodyHash: `body-${index}`,
      sourceType: "document",
      updatedAt: new Date(index < 80 ? "2026-07-09T12:00:00Z" : "2026-07-08T12:00:00Z"),
    }));
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vaultAlpha).write((d) => d.delete(sourceDocuments));
        yield* db.vault(id.vaultAlpha).transaction((tx) => seedSources(tx, [...sources].reverse()));
      }),
    );
    for (const limit of [50, 37]) {
      const ids: unknown[] = [];
      for (let offset = 0; offset < sources.length; offset += limit) {
        const response = await api(
          "GET",
          `/vaults/${id.vaultAlpha}/raw/sources?limit=${limit}&offset=${offset}`,
          aliceToken,
        );
        expect(response.status).toBe(200);
        const page = asPage(response.body);
        expect(page.pagination).toEqual({ limit, offset, total: sources.length });
        ids.push(...itemRecords(page).map((source) => source.id));
      }
      expect(ids).toEqual(sources.map((source) => source.id));
    }
  });

  it("queries sources by metadata, the vault's own fields and dates at their written precision", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    await writeVaultFile(
      id.vaultAlpha,
      "config.yaml",
      "metadata:\n  tradition:\n    type: string\n    description: school of thought\n",
    );
    const query = (body: Record<string, unknown>, token = aliceToken) =>
      api("POST", `/vaults/${id.vaultAlpha}/raw/sources/query`, token, body);
    const paths = (response: ApiResponse) =>
      itemRecords(asPage(response.body)).map((source) => source.file_path);

    const all = await query({});
    expect(all.status).toBe(200);
    expect(asPage(all.body).pagination).toEqual({ limit: 50, offset: 0, total: 4 });
    expect(paths(all)[0]).toBe("raw/books/capital.md");

    expect(paths(await query({ author: "lenin" }))).toEqual(["raw/articles/organization.md"]);
    expect(paths(await query({ tags: ["Economics"] }))).toEqual(["raw/books/capital.md"]);
    expect(paths(await query({ genre: "ESSAY" }))).toEqual(["raw/articles/organization.md"]);
    expect(paths(await query({ date_from: "1867-05", date_to: "1867-05-01" }))).toEqual([
      "raw/books/capital.md",
    ]);
    expect(paths(await query({ date_to: "1866-12" }))).toEqual([]);
    expect(paths(await query({ fields: { tradition: "Marxist" } }))).toEqual([
      "raw/books/capital.md",
    ]);

    const unknown = await query({ fields: { region: "europe" } });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toMatchObject({
      detail: 'Unknown metadata field "region": this vault\'s fields are tradition.',
    });
    expect((await query({ date_from: "1860s" })).status).toBe(422);

    const titled = await query({ sort: "title", limit: 2, offset: 1 });
    expect(asPage(titled.body).pagination).toEqual({ limit: 2, offset: 1, total: 4 });
    expect(paths(titled)).toEqual(["raw/books/encoded title.md", "raw/articles/organization.md"]);

    expect((await query({}, malloryToken)).status).toBe(403);
  });

  it("lists raw sources with search, source-type filter, nullability, and authz", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const sources = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 4 });
    expect(sources.map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
      "raw/articles/organization.md",
      "raw/speeches/mass-strike.md",
      "raw/books/encoded title.md",
    ]);
    const speech = sources.find((source) => source.file_path === "raw/speeches/mass-strike.md");
    expect(speech).toMatchObject({
      title: null,
      url: null,
      origin: null,
      genre: null,
      tags: [],
      derived_extras: {},
    });

    const searched = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?search=Marx`,
      aliceToken,
    );
    expect(searched.status).toBe(200);
    expect(itemRecords(asPage(searched.body)).map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
    ]);
    expect(asPage(searched.body).pagination.total).toBe(1);

    const emptyParams = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?search=&source_type=`,
      aliceToken,
    );
    expect(emptyParams.status).toBe(200);
    expect(asPage(emptyParams.body).pagination.total).toBe(4);

    const filtered = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?source_type=article`,
      aliceToken,
    );
    expect(filtered.status).toBe(200);
    expect(itemRecords(asPage(filtered.body)).map((source) => source.source_type)).toEqual([
      "article",
    ]);
    expect(asPage(filtered.body).pagination.total).toBe(1);

    const byTag = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?tag=party`, aliceToken);
    expect(byTag.status).toBe(200);
    expect(itemRecords(asPage(byTag.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(byTag.body).pagination.total).toBe(1);

    const byTagCase = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=ECONOMICS`,
      aliceToken,
    );
    expect(byTagCase.status).toBe(200);
    expect(itemRecords(asPage(byTagCase.body)).map((source) => source.file_path)).toEqual([
      "raw/books/capital.md",
    ]);
    expect(asPage(byTagCase.body).pagination.total).toBe(1);

    const tagComposed = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&source_type=article`,
      aliceToken,
    );
    expect(tagComposed.status).toBe(200);
    expect(itemRecords(asPage(tagComposed.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(tagComposed.body).pagination.total).toBe(1);

    const tagComposedMiss = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&source_type=book`,
      aliceToken,
    );
    expect(tagComposedMiss.status).toBe(200);
    expect(asPage(tagComposedMiss.body).items).toEqual([]);
    expect(asPage(tagComposedMiss.body).pagination.total).toBe(0);

    const tagSearched = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=party&search=Lenin`,
      aliceToken,
    );
    expect(tagSearched.status).toBe(200);
    expect(itemRecords(asPage(tagSearched.body)).map((source) => source.file_path)).toEqual([
      "raw/articles/organization.md",
    ]);
    expect(asPage(tagSearched.body).pagination.total).toBe(1);

    const tagNoMatch = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/raw/sources?tag=absent`,
      aliceToken,
    );
    expect(tagNoMatch.status).toBe(200);
    expect(asPage(tagNoMatch.body).items).toEqual([]);
    expect(asPage(tagNoMatch.body).pagination.total).toBe(0);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 4 },
    });

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    const paths = async (params: string) =>
      itemRecords(
        asPage(
          (await api("GET", `/vaults/${id.vaultAlpha}/raw/sources?${params}`, aliceToken)).body,
        ),
      ).map((source) => source.file_path);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vaultAlpha).write((d) =>
          d
            .update(sourceDocuments)
            .set({ title: "Imperialism 100% Revised", tags: ["Imperialism"] })
            .where(eq(sourceDocuments.id, id.sourceBook)),
        );
        yield* db
          .vault(id.vaultAlpha)
          .write((d) => d.delete(sourceDocuments).where(eq(sourceDocuments.id, id.sourceArticle)));
      }),
    );
    expect(await paths("search=capital")).toEqual([]);
    expect(await paths("search=100%25 rev")).toEqual(["raw/books/capital.md"]);
    expect(await paths("search=1_0")).toEqual([]);
    expect(await paths("tag=economics")).toEqual([]);
    expect(await paths("tag=IMPERIALISM")).toEqual(["raw/books/capital.md"]);
    expect(await paths("search=lenin")).toEqual([]);
    expect(await paths("tag=party")).toEqual([]);
    const indexed = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vaultAlpha)
          .query((d) =>
            d.all<{ readonly text: number; readonly tags: number }>(
              sql`select (select count(*) from source_text where source_text match '"lenin"') as text, (select count(*) from source_tags where tag = 'party') as tags`,
            ),
          );
      }),
    );
    expect(indexed).toEqual([{ text: 0, tags: 0 }]);
    expect(await paths("search=ma")).toEqual(["raw/books/capital.md"]);

    const nonMember = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`, malloryToken);
    expect(nonMember.status).toBe(403);

    const unauthenticated = await api("GET", `/vaults/${id.vaultAlpha}/raw/sources`);
    expect(unauthenticated.status).toBe(401);
  });
});
