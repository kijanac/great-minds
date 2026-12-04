import { randomUUID } from "node:crypto";

import { searchIndex, VaultFiles } from "@great-minds/database";
import { type Forbidden, type SearchHit, ServiceUnavailable, type Uuid } from "@great-minds/domain";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { type EmbeddingBatchFailed, EmbeddingsService, searchQueryInput } from "./embeddings.ts";
import { ContentStorage } from "./storage.ts";
import { VaultAccessService } from "./vault-access.ts";
import { withFootnoteNotes } from "./wiki-footnotes.ts";

const rrfK = 60;
const maxSearchResults = 20;
const searchArmMultiplier = 2;

export type SearchScope = {
  readonly vaultId: Uuid;
  readonly userId: Uuid;
  readonly correlationId: string;
};

export type Passage = {
  readonly vaultId: Uuid;
  readonly path: string;
  readonly chunkIndex: number;
  readonly heading: string;
  readonly body: string;
  readonly score: number;
};

type SearchServiceShape = {
  readonly passages: (
    scope: SearchScope,
    query: string,
    path?: string,
  ) => Effect.Effect<readonly Passage[], EmbeddingBatchFailed>;
  readonly search: (
    userId: Uuid,
    vaultId: Uuid,
    query: string,
    path: string | undefined,
  ) => Effect.Effect<readonly SearchHit[], Forbidden | ServiceUnavailable>;
};

export class SearchService extends Context.Service<SearchService, SearchServiceShape>()(
  "@great-minds/server/SearchService",
) {}

export const searchWords = (query: string) =>
  query
    .replace(/[^\p{L}\p{N}_\s]/gu, "")
    .split(/\s+/)
    .filter((word) => word.length > 2);

export const SearchServiceLive = Layer.effect(
  SearchService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const storage = yield* ContentStorage;
    const embeddings = yield* EmbeddingsService;
    const access = yield* VaultAccessService;

    const ranked = ({ vaultId, ...scope }: SearchScope, query: string, path?: string) =>
      Effect.gen(function* () {
        if (query.trim().length === 0) {
          return [];
        }
        const armLimit = maxSearchResults * searchArmMultiplier;
        const words = searchWords(query);
        const ftsQuery =
          words.length === 0
            ? `"${query.replaceAll('"', '""')}"`
            : words.map((word) => `"${word}"`).join(" OR ");
        const bm25Conditions: SQL[] = [
          eq(searchIndex.vaultId, vaultId),
          sql`${searchIndex}.rowid = matched.rowid`,
        ];
        const vectorConditions: SQL[] = [
          eq(searchIndex.vaultId, vaultId),
          sql`${searchIndex.embedding} is not null`,
        ];
        if (path !== undefined) {
          bm25Conditions.push(eq(searchIndex.path, path));
          vectorConditions.push(eq(searchIndex.path, path));
        }
        const rank = sql<number>`-matched.rank`;
        const embedded = yield* embeddings.embed([searchQueryInput(query)], {
          vaultId,
          userId: scope.userId,
          eventType: "query.embed",
          phase: "embed:search",
          correlationId: scope.correlationId,
        });
        const queryEmbedding = embedded[0];
        if (queryEmbedding === undefined) {
          return [];
        }
        const queryVector = new Uint8Array(new Float16Array(queryEmbedding).buffer);
        const limit = sql.raw(String(armLimit));
        const documentKey = sql`(select id from search_documents where vault_id = ${vaultId} and path = ${path})`;
        const match =
          path === undefined
            ? sql`${`body : (${ftsQuery})`}`
            : sql`'doc : d' || ${documentKey} || ${` AND body : (${ftsQuery})`}`;
        const matched = sql`(select f.rowid as rowid, f.rank as rank from search_fts f cross join search_index v where f.search_fts match ${match} and v.rowid = f.rowid and v.vault_id = ${vaultId} order by f.rank limit ${limit}) as matched`;
        const nearest =
          path === undefined
            ? sql`vector_quantize_scan('search_index', 'embedding', ${queryVector}, ${limit}) as nearest`
            : sql`(select rowid, distance_cosine_f16(embedding, ${queryVector}) as distance from search_index where vault_id = ${vaultId} and path = ${path} and embedding is not null order by distance limit ${limit}) as nearest`;
        const distance = sql<number>`nearest.distance`;
        const [bm25Rows, vectorRows] = yield* Effect.all(
          [
            vaultFiles.vault(vaultId).query((d) =>
              d
                .select({
                  vaultId: searchIndex.vaultId,
                  path: searchIndex.path,
                  chunkIndex: searchIndex.chunkIndex,
                  heading: searchIndex.heading,
                  body: searchIndex.body,
                  score: rank,
                })
                .from(matched)
                .crossJoin(searchIndex)
                .where(and(...bm25Conditions))
                .orderBy(desc(rank), searchIndex.path, searchIndex.chunkIndex)
                .limit(armLimit),
            ),
            vaultFiles.vault(vaultId).query((d) =>
              d
                .select({
                  vaultId: searchIndex.vaultId,
                  path: searchIndex.path,
                  chunkIndex: searchIndex.chunkIndex,
                  heading: searchIndex.heading,
                  body: searchIndex.body,
                  score: sql<number>`1 - (${distance})`,
                })
                .from(nearest)
                .crossJoin(searchIndex)
                .where(and(sql`${searchIndex}.rowid = nearest.rowid`, ...vectorConditions))
                .orderBy(distance, searchIndex.path, searchIndex.chunkIndex)
                .limit(armLimit),
            ),
          ],
          { concurrency: "unbounded" },
        );
        type SearchRow = (typeof bm25Rows)[number];
        type SearchKey = `${string}:${string}:${number}`;
        const scores = new Map<SearchKey, number>();
        const metadata = new Map<SearchKey, SearchRow>();
        const keyFor = (row: SearchRow): SearchKey =>
          `${row.vaultId}:${row.path}:${row.chunkIndex}`;
        const addRows = (rows: readonly SearchRow[]) => {
          rows.forEach((row, rankIndex) => {
            const key = keyFor(row);
            if (!metadata.has(key)) metadata.set(key, row);
            scores.set(key, (scores.get(key) ?? 0) + 1 / (rrfK + rankIndex + 1));
          });
        };
        addRows(vectorRows);
        addRows(bm25Rows);
        return [...scores.entries()]
          .sort(([, leftScore], [, rightScore]) => rightScore - leftScore)
          .slice(0, maxSearchResults)
          .flatMap(([key, score]) => {
            const row = metadata.get(key);
            return row === undefined
              ? []
              : [
                  {
                    ...row,
                    body: row.body.length > 500 ? row.body.slice(0, 500) : row.body,
                    score,
                  },
                ];
          });
      });

    const passages = (scope: SearchScope, query: string, path?: string) =>
      Effect.flatMap(ranked(scope, query, path), (rows) =>
        withFootnoteNotes(storage, scope.vaultId, rows),
      );

    return {
      passages,
      search: (userId, vaultId, query, path) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          const rows = yield* passages(
            { vaultId, userId, correlationId: `search-${randomUUID()}` },
            query,
            path,
          ).pipe(
            Effect.mapError(
              (error) =>
                new ServiceUnavailable({ detail: `Search is unavailable: ${error.message}` }),
            ),
          );
          return rows.map((row) => ({
            path: row.path,
            chunk_index: row.chunkIndex,
            heading: row.heading,
            text: row.body,
            score: row.score,
          }));
        }),
    } satisfies SearchServiceShape;
  }),
);
