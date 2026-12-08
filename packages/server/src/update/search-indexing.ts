import {
  VaultFiles,
  type DatabaseInfraError,
  type TransactionClient,
  searchIndex,
  sourceDocuments,
  sourceIncarnations,
} from "@great-minds/database";
import { errorDetails, type Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { SQLiteInsertValue } from "drizzle-orm/sqlite-core";
import { Effect, Option } from "effect";

import { COMPILE_STEP_LABELS, UNSEARCHABLE_MESSAGE } from "./compile-contract.ts";
import { AppConfig } from "../platform/config.ts";
import { contentHash } from "../platform/crypto.ts";
import { EmbeddingsService, embeddingTimedOut } from "../platform/embeddings.ts";
import {
  markdownParagraphs,
  parseFrontmatter,
  withoutFootnoteDefinitions,
} from "../platform/markdown.ts";
import { PipelineRunsService, progressSteps } from "../runs/pipeline-runs.ts";
import {
  dropIndexedChunksExcept,
  dropIndexedPathsExcept,
  saveIndexedChunks,
} from "../sources/search-index.ts";
import { setSourceEtag, SourceDocumentsService } from "../sources/source-documents.ts";
import { ContentStorage, READ_CONCURRENCY, vaultOwner } from "../platform/storage.ts";
import { makeCacheReader, recordFailure } from "./compile-cache.ts";
import { SET_ASIDE_AFTER } from "./failure-ledger.ts";
import { logWarn } from "../platform/logging.ts";

export const SEARCH_WRITE_BATCH = 200;

const metadataText = (frontmatter: Record<string, unknown>) => {
  const parts: string[] = [];
  const title = frontmatter.title;
  if (title) parts.push(String(title));
  const precis = frontmatter.precis || frontmatter.description;
  if (precis) parts.push(String(precis));
  const author = frontmatter.author;
  if (author) parts.push(`by ${String(author)}`);
  return parts.length === 0 ? undefined : parts.join("\n\n");
};

type SearchDocument =
  | {
      readonly kind: "source";
      readonly path: string;
      readonly etag: string | null;
      readonly source: typeof sourceDocuments.$inferSelect;
    }
  | { readonly kind: "wiki"; readonly path: string; readonly etag: string | null };

type SearchChunk = {
  readonly chunkIndex: number;
  readonly heading: string;
  readonly body: string;
  readonly contentHash: string;
};

const chunkDocument = (
  parsed: ReturnType<typeof parseFrontmatter>,
  kind: SearchDocument["kind"],
): readonly SearchChunk[] => {
  const result: SearchChunk[] = [];
  const metadata = metadataText(parsed.frontmatter);
  if (metadata !== undefined) {
    result.push({
      chunkIndex: -1,
      heading: "",
      body: metadata,
      contentHash: contentHash("chunk", metadata),
    });
  }
  const body = kind === "wiki" ? withoutFootnoteDefinitions(parsed.body) : parsed.body;
  for (const paragraph of markdownParagraphs(body)) {
    const body =
      paragraph.heading.length === 0 ? paragraph.body : `${paragraph.heading}\n\n${paragraph.body}`;
    result.push({
      chunkIndex: paragraph.index,
      heading: paragraph.heading,
      body,
      contentHash: contentHash("chunk", body),
    });
  }
  return result;
};

export const makeRebuildSearchScope = Effect.gen(function* () {
  const config = yield* AppConfig;
  const vaultFiles = yield* VaultFiles;
  const embeddings = yield* EmbeddingsService;
  const pipeline = yield* PipelineRunsService;
  const storage = yield* ContentStorage;
  const sourceRegistry = yield* SourceDocumentsService;

  return (vaultId: Uuid, runId: Uuid, scope: "raw" | "wiki") =>
    Effect.gen(function* () {
      const prefix = `${scope}/`;
      const cache = makeCacheReader(vaultFiles.vault(vaultId));
      const listed = (yield* storage.listMarkdown(vaultOwner(vaultId), scope)).filter(
        (file) => !file.path.slice(file.path.lastIndexOf("/") + 1).startsWith("_"),
      );
      const files: SearchDocument[] =
        scope === "raw"
          ? yield* Effect.gen(function* () {
              const etagOf = new Map(listed.map((file) => [file.path, file.etag]));
              const registered = yield* vaultFiles.vault(vaultId).query((d) =>
                d
                  .select({ source: sourceDocuments })
                  .from(sourceDocuments)
                  .innerJoin(
                    sourceIncarnations,
                    and(
                      eq(sourceIncarnations.id, sourceDocuments.incarnationId),
                      isNull(sourceIncarnations.deletedAt),
                    ),
                  )
                  .orderBy(asc(sourceDocuments.filePath)),
              );
              return registered.flatMap(({ source }): SearchDocument[] => {
                const etag = etagOf.get(source.filePath);
                return etag === undefined
                  ? []
                  : [{ kind: "source", path: source.filePath, etag, source }];
              });
            })
          : listed.map((file) => ({ kind: "wiki", ...file }));
      const project = (
        document: SearchDocument,
        mutate: (tx: TransactionClient) => Effect.Effect<void, DatabaseInfraError>,
      ) =>
        document.kind === "source"
          ? sourceRegistry.withCurrentBody(vaultId, document.source, mutate)
          : vaultFiles.vault(vaultId).transaction((tx) => mutate(tx).pipe(Effect.as(true)));
      const reportProgress = (done: number) =>
        scope === "raw"
          ? pipeline.updateProgress(
              vaultId,
              runId,
              "index",
              progressSteps(COMPILE_STEP_LABELS.index, "index_sources", {
                counts: { index_sources: [done, files.length] },
              }),
            )
          : Effect.void;
      yield* reportProgress(0);

      const indexedPaths: string[] = [];
      const timedOut: string[] = [];
      const setAsideSearch: string[] = [];
      let indexedChunks = 0;
      for (let start = 0; start < files.length; start += 100) {
        const batch = files.slice(start, start + 100);
        const indexed = yield* vaultFiles.vault(vaultId).query((d) =>
          d
            .select({
              path: searchIndex.path,
              chunkIndex: searchIndex.chunkIndex,
              contentHash: searchIndex.contentHash,
              embeddingModel: searchIndex.embeddingModel,
            })
            .from(searchIndex)
            .where(
              inArray(
                searchIndex.path,
                batch.map((file) => file.path),
              ),
            ),
        );
        const existing = new Map<string, Map<number, string>>();
        const otherModel = new Set<string>();
        for (const row of indexed) {
          const hashes = existing.get(row.path) ?? new Map<number, string>();
          hashes.set(row.chunkIndex, row.contentHash);
          if (row.embeddingModel !== config.embeddingModel) otherModel.add(row.path);
          existing.set(row.path, hashes);
        }

        const stale: SearchDocument[] = [];
        for (const file of batch) {
          if (
            file.kind === "source" &&
            file.etag !== null &&
            file.source.etag === file.etag &&
            !otherModel.has(file.path)
          )
            indexedChunks += existing.get(file.path)?.size ?? 0;
          else stale.push(file);
        }
        const reads = yield* Effect.forEach(
          stale,
          (file) =>
            file.kind === "source"
              ? sourceRegistry
                  .readCurrent(vaultId, file.source)
                  .pipe(Effect.map(Option.getOrUndefined))
              : storage
                  .readText(vaultOwner(vaultId), file.path)
                  .pipe(Effect.map((content) => ({ markdown: parseFrontmatter(content) }))),
          { concurrency: READ_CONCURRENCY },
        );
        const documents: {
          readonly file: SearchDocument;
          readonly registered: boolean;
          readonly indexes: ReadonlySet<number>;
          readonly changed: readonly SearchChunk[];
        }[] = [];
        for (const [index, file] of stale.entries()) {
          const read = reads[index];
          if (read === undefined) continue;
          const chunks = chunkDocument(read.markdown, file.kind);
          documents.push({
            file,
            registered:
              file.kind === "source" &&
              "fileHash" in read &&
              read.fileHash === file.source.fileHash,
            indexes: new Set(chunks.map((chunk) => chunk.chunkIndex)),
            changed: chunks.filter(
              (chunk) =>
                otherModel.has(file.path) ||
                existing.get(file.path)?.get(chunk.chunkIndex) !== chunk.contentHash,
            ),
          });
        }

        type Indexed = (typeof documents)[number];
        type Piece = { readonly document: Indexed; readonly chunks: readonly SearchChunk[] };
        const rows = new Map<Indexed, SQLiteInsertValue<typeof searchIndex>[]>();
        const unindexed = new Set<Indexed>();
        const failureKey = (document: Indexed) =>
          contentHash(
            document.file.path,
            ...document.changed.map((chunk) => chunk.contentHash),
            `model=${config.embeddingModel}`,
            `chars=${config.embeddingRequestChars}`,
            `timeout=${config.embeddingTimeoutSeconds}`,
          );
        const attempts = yield* Effect.forEach(
          documents,
          (document) =>
            document.changed.length === 0
              ? Effect.succeed(0)
              : cache.failedAttempts("embed:search", failureKey(document)),
          { concurrency: "unbounded" },
        );
        const embeddable: Indexed[] = [];
        for (const [index, document] of documents.entries()) {
          if ((attempts[index] ?? 0) >= SET_ASIDE_AFTER) {
            unindexed.add(document);
            setAsideSearch.push(document.file.path);
          } else embeddable.push(document);
        }
        const recordedFailures = new Set<Indexed>();
        const wanted = [
          ...new Set(
            embeddable.flatMap((document) => document.changed.map((chunk) => chunk.contentHash)),
          ),
        ];
        const known = new Map<string, readonly number[]>();
        if (wanted.length > 0)
          for (const row of yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({ contentHash: searchIndex.contentHash, embedding: searchIndex.embedding })
              .from(searchIndex)
              .where(
                sql`${searchIndex}.rowid in (select min(rowid) from search_index where content_hash in (select value from json_each(${JSON.stringify(wanted)})) and embedding_model = ${config.embeddingModel} group by content_hash)`,
              ),
          ))
            if (row.embedding !== null) known.set(row.contentHash, row.embedding);
        const embedPieces = (group: readonly Piece[]) =>
          Effect.result(
            embeddings.embed(
              group.flatMap((piece) => piece.chunks.map((chunk) => chunk.body)),
              { vaultId, runId, eventType: "compile", phase: `embed:search_${scope}` },
            ),
          );
        const claimed = new Set(known.keys());
        const groups: Piece[][] = [];
        let passages = 50;
        for (const document of embeddable) {
          const own = document.changed.filter((chunk) => {
            if (claimed.has(chunk.contentHash)) return false;
            claimed.add(chunk.contentHash);
            return true;
          });
          for (let offset = 0; offset < own.length;) {
            if (passages === 50) {
              groups.push([]);
              passages = 0;
            }
            const chunks = own.slice(offset, offset + 50 - passages);
            groups.at(-1)?.push({ document, chunks });
            passages += chunks.length;
            offset += chunks.length;
          }
        }
        const embedded = yield* Effect.forEach(
          groups,
          (group) =>
            Effect.gen(function* () {
              const together = yield* embedPieces(group);
              if (
                together._tag === "Success" ||
                group.length === 1 ||
                !embeddingTimedOut(together.failure)
              )
                return [{ group, result: together }];
              return yield* Effect.forEach(group, (piece) =>
                embedPieces([piece]).pipe(Effect.map((result) => ({ group: [piece], result }))),
              );
            }),
          { concurrency: config.compileEmbedConcurrency },
        );
        for (const { group, result } of embedded.flat()) {
          if (result._tag === "Failure") {
            if (!embeddingTimedOut(result.failure)) return yield* result.failure;
            const details = errorDetails(result.failure.cause ?? result.failure);
            const [piece] = group;
            if (piece === undefined) continue;
            yield* logWarn("search_index.embed_timeout", {
              vault_id: vaultId,
              run_id: runId,
              scope,
              path: piece.document.file.path,
              passages: piece.chunks.length,
              error_type: details.errorType,
              error: details.message,
            });
            unindexed.add(piece.document);
            if (!recordedFailures.has(piece.document)) {
              recordedFailures.add(piece.document);
              yield* vaultFiles.vault(vaultId).write((d) =>
                recordFailure(d, "embed:search", failureKey(piece.document), {
                  reason: "timeout",
                  message: details.message,
                }),
              );
            }
            continue;
          }
          let position = 0;
          for (const { chunks } of group) {
            for (const chunk of chunks) {
              const embedding = result.success[position];
              position += 1;
              if (embedding === undefined)
                return yield* Effect.die(new Error(`Embedding ${position - 1} missing from batch`));
              known.set(chunk.contentHash, embedding);
            }
          }
        }
        for (const document of embeddable) {
          const documentRows = document.changed.flatMap((chunk) => {
            const embedding = known.get(chunk.contentHash);
            return embedding === undefined
              ? []
              : [
                  {
                    path: document.file.path,
                    chunkIndex: chunk.chunkIndex,
                    heading: chunk.heading,
                    body: chunk.body,
                    contentHash: chunk.contentHash,
                    embedding,
                    embeddingModel: config.embeddingModel,
                    updatedAt: sql`now()`,
                  },
                ];
          });
          if (documentRows.length < document.changed.length) unindexed.add(document);
          if (documentRows.length > 0) rows.set(document, documentRows);
        }
        for (const document of unindexed)
          if (!setAsideSearch.includes(document.file.path)) timedOut.push(document.file.path);

        for (const document of documents) {
          const { file, indexes, registered } = document;
          const upserts = rows.get(document) ?? [];
          const removed = [...(existing.get(file.path)?.keys() ?? [])].some(
            (chunkIndex) => !indexes.has(chunkIndex),
          );
          const etag =
            file.kind === "source" &&
            registered &&
            file.etag !== null &&
            file.etag !== file.source.etag &&
            !unindexed.has(document)
              ? { source: file.source, value: file.etag }
              : undefined;
          if (!unindexed.has(document)) indexedChunks += indexes.size;
          if (indexes.size > 0) indexedPaths.push(file.path);
          if (upserts.length === 0 && !removed && etag === undefined) continue;
          yield* project(file, (tx) =>
            Effect.gen(function* () {
              for (let offset = 0; offset < upserts.length; offset += SEARCH_WRITE_BATCH)
                yield* saveIndexedChunks(tx, upserts.slice(offset, offset + SEARCH_WRITE_BATCH));
              if (removed) yield* dropIndexedChunksExcept(tx, file.path, indexes);
              if (etag !== undefined) yield* setSourceEtag(tx, etag.source, etag.value);
            }),
          );
        }
        yield* reportProgress(start + batch.length);
      }

      if (scope === "wiki") {
        yield* vaultFiles
          .vault(vaultId)
          .write((tx) => dropIndexedPathsExcept(tx, prefix, indexedPaths));
      }
      if (timedOut.length > 0)
        yield* pipeline.recordWarning(vaultId, runId, {
          phase: scope === "raw" ? "index" : "publish",
          message:
            "documents not yet searchable (embedding timed out); the next Update retries them",
          count: timedOut.length,
          items: timedOut,
        });
      if (setAsideSearch.length > 0)
        yield* pipeline.recordWarning(vaultId, runId, {
          phase: scope === "raw" ? "index" : "publish",
          message: UNSEARCHABLE_MESSAGE,
          count: setAsideSearch.length,
          items: setAsideSearch.toSorted(),
        });
      yield* vaultFiles.vault(vaultId).quantizeSearchIndex;
      return indexedChunks;
    });
});
