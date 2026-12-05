import {
  searchIndex,
  sourceDocuments,
  type VaultDatabase,
  wikiArticles,
} from "@great-minds/database";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { Effect } from "effect";

export const documentAtPath = (db: VaultDatabase, path: string) =>
  db
    .query((d) =>
      path.startsWith("wiki/")
        ? d
            .select({ id: wikiArticles.id, title: wikiArticles.title })
            .from(wikiArticles)
            .where(eq(wikiArticles.filePath, path))
            .limit(1)
        : d
            .select({ id: sourceDocuments.id, title: sourceDocuments.title })
            .from(sourceDocuments)
            .where(eq(sourceDocuments.filePath, path))
            .limit(1),
    )
    .pipe(Effect.map(([row]) => ({ document_id: row?.id ?? null, title: row?.title ?? null })));

export const indexedChunkCount = (db: VaultDatabase, path: string) =>
  db
    .query((d) =>
      d
        .select({ count: sql<number>`count(*)` })
        .from(searchIndex)
        .where(and(eq(searchIndex.path, path), gte(searchIndex.chunkIndex, 0))),
    )
    .pipe(Effect.map((rows) => (rows[0]?.count ?? 0) || undefined));

export const documentOutline = (db: VaultDatabase, path: string) =>
  Effect.gen(function* () {
    const chunks = yield* db.query((d) =>
      d
        .select({
          chunkIndex: searchIndex.chunkIndex,
          heading: searchIndex.heading,
        })
        .from(searchIndex)
        .where(eq(searchIndex.path, path))
        .orderBy(asc(searchIndex.chunkIndex)),
    );
    const sections: { start: number; end: number; heading: string }[] = [];
    for (const chunk of chunks) {
      const last = sections[sections.length - 1];
      if (
        last === undefined ||
        last.heading !== chunk.heading ||
        last.end !== chunk.chunkIndex - 1
      ) {
        sections.push({
          start: chunk.chunkIndex,
          end: chunk.chunkIndex,
          heading: chunk.heading,
        });
      } else {
        last.end = chunk.chunkIndex;
      }
    }
    return sections;
  });
