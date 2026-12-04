import { searchIndex, sourceDocuments, type VaultFiles, wikiArticles } from "@great-minds/database";
import type { QuerySourceData, Uuid } from "@great-minds/domain";
import { and, asc, eq, gte, sql } from "drizzle-orm";
import { Effect } from "effect";

import type { SourceDetail } from "./tool.ts";

const maxSourceHits = 8;

export type Sources = ReturnType<typeof makeSources>;

export const makeSources = (vaultFiles: VaultFiles["Service"]) => {
  const documentForPath = (vaultId: Uuid, path: string) =>
    vaultFiles
      .vault(vaultId)
      .query((d) =>
        path.startsWith("wiki/")
          ? d
              .select({ id: wikiArticles.id, title: wikiArticles.title })
              .from(wikiArticles)
              .where(and(eq(wikiArticles.vaultId, vaultId), eq(wikiArticles.filePath, path)))
              .limit(1)
          : d
              .select({ id: sourceDocuments.id, title: sourceDocuments.title })
              .from(sourceDocuments)
              .where(and(eq(sourceDocuments.vaultId, vaultId), eq(sourceDocuments.filePath, path)))
              .limit(1),
      )
      .pipe(Effect.map(([row]) => ({ document_id: row?.id ?? null, title: row?.title ?? null })));

  const resolve = (
    vaultId: Uuid,
    source: QuerySourceData,
    detail: SourceDetail = {},
  ): Effect.Effect<QuerySourceData> =>
    Effect.gen(function* () {
      if (source.type === "article" || source.type === "raw") {
        return {
          ...source,
          ...(yield* documentForPath(vaultId, source.path)),
          ...(detail.full === true ? { full: true } : {}),
          ...(detail.outline === true ? { outline: true } : {}),
          ...(detail.chunks === undefined ? {} : { chunks: detail.chunks }),
        };
      }
      const results = detail.results === undefined ? {} : { results: detail.results };
      if (source.type === "query") return { ...source, ...results };
      const title =
        source.path === undefined
          ? {}
          : { title: (yield* documentForPath(vaultId, source.path)).title };
      if (source.type === "links") return { ...source, ...title, ...results };
      return {
        ...source,
        ...title,
        ...results,
        ...(detail.hits === undefined ? {} : { hits: detail.hits }),
      };
    });

  const chunkCount = (vaultId: Uuid, path: string) =>
    vaultFiles
      .vault(vaultId)
      .query((d) =>
        d
          .select({ count: sql<number>`count(*)` })
          .from(searchIndex)
          .where(
            and(
              eq(searchIndex.vaultId, vaultId),
              eq(searchIndex.path, path),
              gte(searchIndex.chunkIndex, 0),
            ),
          ),
      )
      .pipe(Effect.map((rows) => (rows[0]?.count ?? 0) || undefined));

  const hits = (
    vaultId: Uuid,
    rows: readonly { readonly path: string; readonly chunkIndex: number }[],
  ) => {
    const byPath = new Map<string, number[]>();
    for (const row of rows) {
      const chunks = byPath.get(row.path);
      if (chunks !== undefined) chunks.push(row.chunkIndex);
      else if (byPath.size < maxSourceHits) byPath.set(row.path, [row.chunkIndex]);
    }
    return Effect.forEach(
      byPath,
      ([path, chunks]) =>
        documentForPath(vaultId, path).pipe(Effect.map(({ title }) => ({ path, title, chunks }))),
      { concurrency: 4 },
    );
  };

  const outline = (vaultId: Uuid, path: string) =>
    Effect.gen(function* () {
      const chunks = yield* vaultFiles.vault(vaultId).query((d) =>
        d
          .select({
            chunkIndex: searchIndex.chunkIndex,
            heading: searchIndex.heading,
          })
          .from(searchIndex)
          .where(and(eq(searchIndex.vaultId, vaultId), eq(searchIndex.path, path)))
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

  return { resolve, chunkCount, hits, outline };
};
