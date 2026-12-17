import { randomUUID } from "node:crypto";

import { searchIndex, VaultFiles } from "@great-minds/database";
import { type Forbidden, type SearchHit, ServiceUnavailable, type Uuid } from "@great-minds/domain";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { EmbeddingsService, searchQueryInput } from "../platform/embeddings.ts";
import type { ProviderFailure } from "../platform/llm.ts";
import { ContentStorage } from "../platform/storage.ts";
import { type MemberGrant } from "../vaults/vault-access.ts";
import { withFootnoteNotes } from "./wiki-footnotes.ts";

const HIT_BODY_LIMIT = 500;

const rrfK = 60;
const maxSearchResults = 20;
const searchArmMultiplier = 2;

export type SearchScope = {
  readonly vaultId: Uuid;
  readonly userId: Uuid;
  readonly correlationId: string;
  readonly replyId?: Uuid;
};

export type Passage = {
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
  ) => Effect.Effect<readonly Passage[], ProviderFailure>;
  readonly search: (
    grant: MemberGrant,
    query: string,
    path: string | undefined,
  ) => Effect.Effect<readonly SearchHit[], Forbidden | ServiceUnavailable>;
};

export class SearchService extends Context.Service<SearchService, SearchServiceShape>()(
  "@great-minds/server/SearchService",
) {}

export const SearchServiceLive = Layer.effect(
  SearchService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const storage = yield* ContentStorage;
    const embeddings = yield* EmbeddingsService;

    const ranked = ({ vaultId, ...scope }: SearchScope, query: string, path?: string) =>
      Effect.gen(function* () {
        if (query.trim().length === 0) {
          return [];
        }
        const armLimit = maxSearchResults * searchArmMultiplier;
        const ftsQuery = query
          .trim()
          .split(/\s+/)
          .map((term) => `"${term.replaceAll('"', '""')}"`)
          .join(" OR ");
        const bm25Conditions: SQL[] = [sql`${searchIndex}.rowid = matched.rowid`];
        const vectorConditions: SQL[] = [sql`${searchIndex.embedding} is not null`];
        if (path !== undefined) {
          bm25Conditions.push(eq(searchIndex.path, path));
          vectorConditions.push(eq(searchIndex.path, path));
        }
        const documentRows =
          path === undefined
            ? []
            : yield* vaultFiles
                .vault(vaultId)
                .query((d) =>
                  d.all<{ id: number }>(sql`select id from search_documents where path = ${path}`),
                );
        const documentId = documentRows[0]?.id;
        if (path !== undefined && documentId === undefined) {
          return [];
        }
        const rank = sql<number>`-matched.rank`;
        const embedded = yield* embeddings.embed([searchQueryInput(query)], {
          vaultId,
          userId: scope.userId,
          eventType: "query.embed",
          phase: scope.replyId ? "embed:ask" : "embed:search",
          replyId: scope.replyId,
          correlationId: scope.correlationId,
        });
        const queryEmbedding = embedded[0];
        if (queryEmbedding === undefined) {
          return [];
        }
        const queryVector = new Uint8Array(new Float16Array(queryEmbedding).buffer);
        const limit = sql.raw(String(armLimit));
        const match =
          documentId === undefined
            ? `body : (${ftsQuery})`
            : `doc : d${documentId} AND body : (${ftsQuery})`;
        const matched = sql`(select f.rowid as rowid, f.rank as rank from search_fts f where f.search_fts match ${match} order by f.rank limit ${limit}) as matched`;
        const nearest =
          path === undefined
            ? sql`vector_quantize_scan('search_index', 'embedding', ${queryVector}, ${limit}) as nearest`
            : sql`(select rowid, distance_cosine_f16(embedding, ${queryVector}) as distance from search_index where path = ${path} and embedding is not null order by distance limit ${limit}) as nearest`;
        const distance = sql<number>`nearest.distance`;
        const chunkColumns = {
          path: searchIndex.path,
          chunkIndex: searchIndex.chunkIndex,
          heading: searchIndex.heading,
          body: searchIndex.body,
        };
        const [bm25Rows, vectorRows] = yield* Effect.all(
          [
            vaultFiles.vault(vaultId).query((d) =>
              d
                .select({ ...chunkColumns, score: rank })
                .from(matched)
                .crossJoin(searchIndex)
                .where(and(...bm25Conditions))
                .orderBy(desc(rank), searchIndex.path, searchIndex.chunkIndex)
                .limit(armLimit),
            ),
            vaultFiles.vault(vaultId).query((d) =>
              d
                .select({ ...chunkColumns, score: sql<number>`1 - (${distance})` })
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
        type SearchKey = `${string}:${number}`;
        const scores = new Map<SearchKey, number>();
        const metadata = new Map<SearchKey, SearchRow>();
        const keyFor = (row: SearchRow): SearchKey => `${row.path}:${row.chunkIndex}`;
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
                    body:
                      row.body.length > HIT_BODY_LIMIT
                        ? row.body.slice(0, HIT_BODY_LIMIT)
                        : row.body,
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
      search: ({ userId, vaultId }, query, path) =>
        Effect.gen(function* () {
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
