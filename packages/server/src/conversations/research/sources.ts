import type { VaultFiles } from "@great-minds/database";
import type {
  QuerySourceArticle,
  QuerySourceData,
  QuerySourceSearch,
  Uuid,
} from "@great-minds/domain";
import { Effect } from "effect";

import {
  documentAtPath,
  documentOutline,
  indexedChunkCount,
} from "../../library/document-index.ts";
import { SMALL_FAN_OUT } from "../../platform/policy.ts";

const maxSourceHits = 8;

export type SourceDetail = Pick<QuerySourceArticle, "full" | "outline" | "chunks"> &
  Pick<QuerySourceSearch, "results" | "hits">;

export type Sources = ReturnType<typeof makeSources>;

export const makeSources = (vaultFiles: VaultFiles["Service"]) => {
  const documentForPath = (vaultId: Uuid, path: string) =>
    documentAtPath(vaultFiles.vault(vaultId), path);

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
    indexedChunkCount(vaultFiles.vault(vaultId), path);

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
      { concurrency: SMALL_FAN_OUT },
    );
  };

  const outline = (vaultId: Uuid, path: string) => documentOutline(vaultFiles.vault(vaultId), path);

  return { resolve, chunkCount, hits, outline };
};
