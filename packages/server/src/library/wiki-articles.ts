import { backlinks, type VaultDatabase, wikiArticles } from "@great-minds/database";
import type { WikiArticleOverview } from "@great-minds/domain";
import { and, eq, ne, sql } from "drizzle-orm";
import { Effect } from "effect";

const WIKI_INDEX_PATH = "wiki/_index.md";

export const liveArticleConditions = () => [
  eq(wikiArticles.archived, false),
  ne(wikiArticles.filePath, WIKI_INDEX_PATH),
];

export const countLiveArticles = (db: VaultDatabase) =>
  db
    .query((d) =>
      d
        .select({ total: sql<number>`count(*)` })
        .from(wikiArticles)
        .where(and(...liveArticleConditions())),
    )
    .pipe(Effect.map((rows) => rows[0]?.total ?? 0));

export const liveInboundLinks = sql<number>`(select count(*) from ${backlinks} join ${wikiArticles} as linking on linking.id = ${backlinks.sourceArticleId} where ${backlinks.targetArticleId} = ${wikiArticles.id} and not linking.archived)`;

export const wikiSlug = (filePath: string) => filePath.replace(/^wiki\//, "").replace(/\.md$/, "");

export const wikiOverview = (row: {
  readonly filePath: string;
  readonly title: string;
  readonly precis: string;
  readonly updatedAt: Date | null;
}): WikiArticleOverview => ({
  file_path: row.filePath,
  title: row.title,
  precis: row.precis,
  updated_at: row.updatedAt,
  slug: wikiSlug(row.filePath),
});
