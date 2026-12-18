import { backlinks, searchIndex } from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  id,
  currentFixture,
  runDb,
  writeVaultFile,
  api,
  asRecord,
  asPage,
  itemRecords,
  asArray,
  useReadEndpoints,
} from "./fixtures/read-endpoints.ts";

const expectMembersOnly = async (path: string) => {
  const { malloryToken } = currentFixture();
  expect((await api("GET", `/vaults/${id.vaultAlpha}${path}`, malloryToken)).status).toBe(403);
  expect((await api("GET", `/vaults/${id.vaultAlpha}${path}`)).status).toBe(401);
};

describe("library reads", () => {
  useReadEndpoints();

  it("looks up source and wiki titles together within a member's vault", async () => {
    const { aliceToken, malloryToken } = currentFixture();
    const endpoint = `/vaults/${id.vaultAlpha}/doc/titles`;
    const paths = [
      "raw/books/capital.md",
      "wiki/alpha-practice.md",
      "raw/books/missing.md",
      "raw/books/capital.md",
    ];
    const result = await api("POST", endpoint, aliceToken, { paths });
    expect(result.status).toBe(200);
    expect(asArray(result.body)).toHaveLength(2);
    expect(result.body).toEqual(
      expect.arrayContaining([
        {
          path: "raw/books/capital.md",
          title: "Capital Volume",
          author: "Karl Marx",
          precis: "A critique of political economy",
        },
        {
          path: "wiki/alpha-practice.md",
          title: "alpha Practice",
          author: null,
          precis: "Alpha precis",
        },
      ]),
    );
    expect((await api("POST", endpoint, malloryToken, { paths })).status).toBe(403);
    expect((await api("POST", endpoint, aliceToken, { paths: [] })).status).toBe(422);
  });

  it("lists wiki articles alphabetically, filters archived/index/run rows, and enforces authz", async () => {
    const { aliceToken, aliceApiKey: rawKey } = currentFixture();
    const listed = await api("GET", `/vaults/${id.vaultAlpha}/wiki`, aliceToken);
    expect(listed.status).toBe(200);
    const page = asPage(listed.body);
    const articles = itemRecords(page);
    expect(page.pagination).toEqual({ limit: 50, offset: 0, total: 3 });
    expect(articles.map((article) => article.slug)).toEqual([
      "alpha-practice",
      "beta-theory",
      "gamma-lines",
    ]);
    expect(articles.map((article) => article.file_path)).not.toContain("wiki/_index.md");
    expect(articles.map((article) => article.title)).not.toContain("Archived Essay");

    const byRun = await api("GET", `/vaults/${id.vaultAlpha}/wiki?run=${id.runAlpha}`, aliceToken);
    expect(byRun.status).toBe(200);
    expect(itemRecords(asPage(byRun.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
      "gamma-lines",
    ]);

    const withApiKey = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=1`, rawKey);
    expect(withApiKey.status).toBe(200);
    expect(asPage(withApiKey.body).items).toHaveLength(1);

    const byTitle = await api("GET", `/vaults/${id.vaultAlpha}/wiki?contains=BETA`, aliceToken);
    expect(byTitle.status).toBe(200);
    expect(itemRecords(asPage(byTitle.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
    ]);
    expect(asPage(byTitle.body).pagination.total).toBe(1);

    const byPrecis = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?contains=gamma%20precis`,
      aliceToken,
    );
    expect(byPrecis.status).toBe(200);
    expect(itemRecords(asPage(byPrecis.body)).map((article) => article.slug)).toEqual([
      "gamma-lines",
    ]);

    const noMatch = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?contains=nonexistent`,
      aliceToken,
    );
    expect(noMatch.status).toBe(200);
    expect(asPage(noMatch.body).items).toEqual([]);

    const byTag = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=practice`, aliceToken);
    expect(byTag.status).toBe(200);
    expect(itemRecords(asPage(byTag.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
    ]);
    expect(asPage(byTag.body).pagination.total).toBe(1);

    const byTagCase = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=THEORY`, aliceToken);
    expect(byTagCase.status).toBe(200);
    expect(itemRecords(asPage(byTagCase.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
    ]);

    const tagComposed = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/wiki?tag=practice&run=${id.runAlpha}`,
      aliceToken,
    );
    expect(tagComposed.status).toBe(200);
    expect(itemRecords(asPage(tagComposed.body)).map((article) => article.slug)).toEqual([
      "alpha-practice",
    ]);

    const tagNoMatch = await api("GET", `/vaults/${id.vaultAlpha}/wiki?tag=absent`, aliceToken);
    expect(tagNoMatch.status).toBe(200);
    expect(asPage(tagNoMatch.body).items).toEqual([]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body).pagination).toEqual({ limit: 0, offset: 0, total: 3 });
    expect(asPage(zero.body).items).toEqual([]);

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/wiki?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body).items).toEqual([]);

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/wiki?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    await expectMembersOnly("/wiki");
  });

  it("returns the whole contents list and the most-linked articles in one response", async () => {
    const { aliceToken } = currentFixture();
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.vault(id.vaultAlpha).write((d) =>
          d.insert(backlinks).values([
            { sourceArticleId: id.articleAlpha, targetArticleId: id.articleGamma },
            { sourceArticleId: id.articleBeta, targetArticleId: id.articleGamma },
          ]),
        ),
      ),
    );
    const contents = await api("GET", `/vaults/${id.vaultAlpha}/wiki/contents`, aliceToken);
    expect(contents.status).toBe(200);
    const body = asRecord(contents.body);
    const slugs = (value: unknown) => asArray(value).map((article) => asRecord(article).slug);
    expect(slugs(body.articles)).toEqual(["alpha-practice", "beta-theory", "gamma-lines"]);
    expect(slugs(body.start_here)).toEqual(["gamma-lines", "alpha-practice", "beta-theory"]);

    await expectMembersOnly("/wiki/contents");
  });

  it("lists recent wiki articles by updated time with pagination boundaries", async () => {
    const { aliceToken } = currentFixture();
    const recent = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent`, aliceToken);
    expect(recent.status).toBe(200);
    expect(itemRecords(asPage(recent.body)).map((article) => article.slug)).toEqual([
      "beta-theory",
      "alpha-practice",
      "gamma-lines",
    ]);

    const zero = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=0`, aliceToken);
    expect(zero.status).toBe(200);
    expect(asPage(zero.body)).toEqual({
      items: [],
      pagination: { limit: 0, offset: 0, total: 3 },
    });

    const cap = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=200`, aliceToken);
    expect(cap.status).toBe(200);
    expect(asPage(cap.body).pagination.limit).toBe(200);

    const pastEnd = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?offset=99`, aliceToken);
    expect(pastEnd.status).toBe(200);
    expect(asPage(pastEnd.body)).toEqual({
      items: [],
      pagination: { limit: 50, offset: 99, total: 3 },
    });

    const overCap = await api("GET", `/vaults/${id.vaultAlpha}/wiki/recent?limit=201`, aliceToken);
    expect(overCap.status).toBe(422);

    await expectMembersOnly("/wiki/recent");
  });

  it("reads document bodies from storage with registry lookup, archived fallback, encoding, and authz", async () => {
    const { aliceToken } = currentFixture();
    const wikiDoc = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/alpha-practice.md`,
      aliceToken,
    );
    expect(wikiDoc.status).toBe(200);
    expect(wikiDoc.body).toMatchObject({
      body: "# Alpha Practice\n\nAlpha body.",
      archived: false,
      superseded_by: null,
      article: {
        kind: "wiki",
        id: id.articleAlpha,
        file_path: "wiki/alpha-practice.md",
        slug: "alpha-practice",
        tags: ["practice"],
      },
    });

    const encodedSlash = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki%2Falpha-practice.md`,
      aliceToken,
    );
    expect(encodedSlash.status).toBe(200);
    expect(asRecord(asRecord(encodedSlash.body).article).file_path).toBe("wiki/alpha-practice.md");

    const rawDoc = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/books/capital.md`,
      aliceToken,
    );
    expect(rawDoc.status).toBe(200);
    expect(rawDoc.body).toMatchObject({
      body: "# Capital\n\nCapital body.",
      article: {
        kind: "source",
        id: id.sourceBook,
        file_path: "raw/books/capital.md",
        title: "Capital Volume",
        derived_extras: { tradition: "marxist" },
      },
    });

    const encodedSpace = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/books/encoded%20title.md`,
      aliceToken,
    );
    expect(encodedSpace.status).toBe(200);
    expect(encodedSpace.body).toMatchObject({
      body: "Encoded path body.",
      article: {
        kind: "source",
        file_path: "raw/books/encoded title.md",
      },
    });

    const archived = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/archived-essay.md`,
      aliceToken,
    );
    expect(archived.status).toBe(200);
    expect(archived.body).toMatchObject({
      body: "# Archived Essay\n\nArchived body.",
      archived: true,
      superseded_by: "beta-theory",
      article: {
        kind: "wiki",
        id: id.articleArchived,
        file_path: "archive/archived-essay.md",
        slug: "archive/archived-essay",
      },
    });

    const dbRowWithoutFile = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=raw/articles/organization.md`,
      aliceToken,
    );
    expect(dbRowWithoutFile.status).toBe(404);
    expect(dbRowWithoutFile.body).toMatchObject({
      detail: "Document not found: raw/articles/organization.md",
    });

    const fileWithoutRow = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/orphan-on-disk.md`,
      aliceToken,
    );
    expect(fileWithoutRow.status).toBe(404);
    expect(fileWithoutRow.body).toMatchObject({
      detail: "Document not found: wiki/orphan-on-disk.md",
    });

    const invalid = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/doc?path=wiki/%5Cbad.md`,
      aliceToken,
    );
    expect(invalid.status).toBe(400);

    await expectMembersOnly("/doc?path=wiki/alpha-practice.md");
  });

  it("reads chunk ranges with inclusive slicing, the 100 chunk cap, and authz", async () => {
    const { aliceToken } = currentFixture();
    const cappedQuery = new URLSearchParams({
      path: "raw/books/capital.md",
      start: "0",
      end: "200",
    });
    const capped = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${cappedQuery.toString()}`,
      aliceToken,
    );
    expect(capped.status).toBe(200);
    const cappedChunks = asArray(capped.body).map(asRecord);
    expect(cappedChunks).toHaveLength(100);
    expect(cappedChunks[0]).toMatchObject({
      path: "raw/books/capital.md",
      chunk_index: 0,
      heading: "Opening",
      body: "Capital chunk 0",
      content_hash: "chunk-hash-0",
    });
    expect(cappedChunks.at(-1)).toMatchObject({ chunk_index: 99 });

    const tailQuery = new URLSearchParams({
      path: "raw/books/capital.md",
      start: "100",
      end: "200",
    });
    const tail = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?${tailQuery.toString()}`,
      aliceToken,
    );
    expect(tail.status).toBe(200);
    expect(asArray(tail.body).map((chunk) => asRecord(chunk).chunk_index)).toEqual([
      100, 101, 102, 103, 104,
    ]);

    const inverted = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=7&end=3`,
      aliceToken,
    );
    expect(inverted.status).toBe(200);
    expect(inverted.body).toEqual([]);

    const missingPath = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fmissing.md&start=0&end=3`,
      aliceToken,
    );
    expect(missingPath.status).toBe(200);
    expect(missingPath.body).toEqual([]);

    const negativeStart = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=-1&end=1`,
      aliceToken,
    );
    expect(negativeStart.status).toBe(200);
    expect(
      (negativeStart.body as ReadonlyArray<{ chunk_index: number }>).map(
        (chunk) => chunk.chunk_index,
      ),
    ).toEqual([0, 1]);

    const invalidQuery = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=raw%2Fbooks%2Fcapital.md&start=0`,
      aliceToken,
    );
    expect(invalidQuery.status).toBe(422);

    await expectMembersOnly(`/chunks?${cappedQuery.toString()}`);
  });

  it("returns each wiki paragraph with the footnotes it cites, read from the article file", async () => {
    const { aliceToken } = currentFixture();
    await writeVaultFile(
      id.vaultAlpha,
      "wiki/alpha-practice.md",
      [
        "---",
        "title: alpha Practice",
        "---",
        "# Alpha Practice",
        "",
        "Alpha grew[^1].",
        "",
        "Then it spread[^2][^1].",
        "",
        "---",
        "",
        '[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
        '[^2]: [Source B](raw/books/capital.md) — "spread"',
        "",
      ].join("\n"),
    );
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.vault(id.vaultAlpha).write((d) =>
          d.insert(searchIndex).values(
            ["Alpha grew[^1].", "Then it spread[^2][^1]."].map((body, chunkIndex) => ({
              path: "wiki/alpha-practice.md",
              chunkIndex,
              heading: "Alpha Practice",
              body,
              contentHash: `alpha-${chunkIndex}`,
            })),
          ),
        ),
      ),
    );
    const response = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/chunks?path=wiki%2Falpha-practice.md&start=0&end=5`,
      aliceToken,
    );
    expect(response.status).toBe(200);
    expect(asArray(response.body).map((chunk) => asRecord(chunk).body)).toEqual([
      'Alpha grew[^1].\n\n[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
      'Then it spread[^2][^1].\n\n[^2]: [Source B](raw/books/capital.md) — "spread"\n[^1]: [Source A](raw/books/capital.md#^p2) — "grew"',
    ]);
  });

  it("reads live wiki links with archived exclusions, 404s non-wiki paths, and enforces authz", async () => {
    const { aliceToken } = currentFixture();
    const alphaQuery = new URLSearchParams({ path: "wiki/alpha-practice.md" });
    const alphaLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${alphaQuery.toString()}`,
      aliceToken,
    );
    expect(alphaLinks.status).toBe(200);
    expect(alphaLinks.body).toEqual({
      outgoing: [
        {
          file_path: "wiki/beta-theory.md",
          title: "Beta Theory",
          precis: "Beta precis",
          updated_at: "2026-07-09T12:00:00.000Z",
          slug: "beta-theory",
        },
      ],
      incoming: [
        {
          file_path: "wiki/gamma-lines.md",
          title: "gamma Lines",
          precis: "Gamma precis",
          updated_at: "2026-07-08T12:00:00.000Z",
          slug: "gamma-lines",
        },
      ],
      related: [
        {
          file_path: "wiki/beta-theory.md",
          title: "Beta Theory",
          precis: "Beta precis",
          updated_at: "2026-07-09T12:00:00.000Z",
          slug: "beta-theory",
        },
      ],
    });

    const betaQuery = new URLSearchParams({ path: "wiki/beta-theory.md" });
    const betaLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${betaQuery.toString()}`,
      aliceToken,
    );
    expect(betaLinks.status).toBe(200);
    expect(betaLinks.body).toMatchObject({
      outgoing: [],
      incoming: [{ file_path: "wiki/alpha-practice.md" }],
      related: [],
    });

    const rawQuery = new URLSearchParams({ path: "raw/books/capital.md" });
    const rawLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${rawQuery.toString()}`,
      aliceToken,
    );
    expect(rawLinks.status).toBe(404);
    expect(rawLinks.body).toMatchObject({ detail: "Not a wiki article: raw/books/capital.md" });

    const archivedQuery = new URLSearchParams({ path: "archive/archived-essay.md" });
    const archivedLinks = await api(
      "GET",
      `/vaults/${id.vaultAlpha}/links?${archivedQuery.toString()}`,
      aliceToken,
    );
    expect(archivedLinks.status).toBe(404);

    await expectMembersOnly(`/links?${alphaQuery.toString()}`);
  });
});
