import {
  backlinks,
  VaultFiles,
  searchIndex,
  sourceDocuments,
  topicRelated,
  topics,
  wikiArticles,
  type VaultDatabase,
} from "@great-minds/database";
import {
  BadRequest,
  Forbidden,
  NotFound,
  type Chunk,
  type ChunkRangeQuery,
  type DocResponse,
  type DocumentTitle,
  type LinkedArticles,
  type LinkQuery,
  type Uuid,
  type WikiArticle,
} from "@great-minds/domain";
import { alias } from "drizzle-orm/sqlite-core";
import { and, asc, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { stripFrontmatter } from "../platform/markdown.ts";
import { ContentStorage, safeMarkdownPath, vaultOwner } from "../platform/storage.ts";
import { withFootnoteNotes } from "./wiki-footnotes.ts";
import { sourceDocument } from "../sources/document-metadata.ts";
import { wikiOverview, wikiSlug } from "./wiki-articles.ts";
import { type MemberGrant } from "../vaults/vault-access.ts";

const MAX_CHUNK_SPAN = 100;
const RELATED_ARTICLES = 5;

type DocumentsServiceShape = {
  readonly documentTitles: (
    grant: MemberGrant,
    paths: readonly string[],
  ) => Effect.Effect<readonly DocumentTitle[]>;
  readonly readDocument: (
    grant: MemberGrant,
    path: string,
  ) => Effect.Effect<DocResponse, BadRequest | Forbidden | NotFound>;
  readonly readSource: (
    grant: MemberGrant,
    sourceId: Uuid,
  ) => Effect.Effect<DocResponse, Forbidden | NotFound>;
  readonly readChunks: (
    grant: MemberGrant,
    query: ChunkRangeQuery,
  ) => Effect.Effect<readonly Chunk[], Forbidden>;
  readonly readLinks: (
    grant: MemberGrant,
    query: LinkQuery,
  ) => Effect.Effect<LinkedArticles, Forbidden | NotFound>;
};

export class DocumentsService extends Context.Service<DocumentsService, DocumentsServiceShape>()(
  "@great-minds/server/DocumentsService",
) {}

const wikiArticle = (vaultId: Uuid, row: typeof wikiArticles.$inferSelect): WikiArticle => ({
  kind: "wiki",
  id: row.id,
  vault_id: vaultId,
  topic_id: row.topicId,
  file_path: row.filePath,
  body_hash: row.bodyHash,
  title: row.title,
  precis: row.precis,
  tags: row.tags,
  created_at: row.createdAt,
  updated_at: row.updatedAt,
  slug: wikiSlug(row.filePath),
});

const safeDocumentReadPath = (path: string) => {
  const normalized = safeMarkdownPath(path);
  const parts = normalized?.split("/") ?? [];
  return (parts[0] === "wiki" && parts.length >= 2) || (parts[0] === "raw" && parts.length >= 3)
    ? normalized
    : undefined;
};

const first = <A>(rows: readonly A[]) => rows[0];

export const chunkRange = (
  db: VaultDatabase,
  storage: ContentStorage["Service"],
  vaultId: Uuid,
  path: string,
  start: number,
  end: number,
) =>
  Effect.gen(function* () {
    const rows = yield* db.query((d) =>
      d
        .select({
          path: searchIndex.path,
          chunkIndex: searchIndex.chunkIndex,
          heading: searchIndex.heading,
          body: searchIndex.body,
          contentHash: searchIndex.contentHash,
        })
        .from(searchIndex)
        .where(
          and(
            eq(searchIndex.path, path),
            gte(searchIndex.chunkIndex, start),
            lte(searchIndex.chunkIndex, end),
          ),
        )
        .orderBy(asc(searchIndex.chunkIndex)),
    );
    return yield* withFootnoteNotes(storage, vaultId, rows);
  });

export const articleLinks = (db: VaultDatabase, path: string) =>
  Effect.gen(function* () {
    const sourceArticle = yield* db.query((d) =>
      d
        .select({ id: wikiArticles.id, topicId: wikiArticles.topicId })
        .from(wikiArticles)
        .where(and(eq(wikiArticles.filePath, path), eq(wikiArticles.archived, false)))
        .limit(1),
    );
    const source = first(sourceArticle);
    if (source === undefined) return undefined;

    const outgoingArticle = alias(wikiArticles, "outgoing_article");
    const incomingArticle = alias(wikiArticles, "incoming_article");
    const outgoing = yield* db.query((d) =>
      d
        .select({
          filePath: outgoingArticle.filePath,
          title: outgoingArticle.title,
          precis: outgoingArticle.precis,
          updatedAt: outgoingArticle.updatedAt,
        })
        .from(backlinks)
        .innerJoin(outgoingArticle, eq(outgoingArticle.id, backlinks.targetArticleId))
        .where(and(eq(backlinks.sourceArticleId, source.id), eq(outgoingArticle.archived, false)))
        .orderBy(asc(sql`lower(${outgoingArticle.title})`)),
    );
    const incoming = yield* db.query((d) =>
      d
        .select({
          filePath: incomingArticle.filePath,
          title: incomingArticle.title,
          precis: incomingArticle.precis,
          updatedAt: incomingArticle.updatedAt,
        })
        .from(backlinks)
        .innerJoin(incomingArticle, eq(incomingArticle.id, backlinks.sourceArticleId))
        .where(and(eq(backlinks.targetArticleId, source.id), eq(incomingArticle.archived, false)))
        .orderBy(asc(sql`lower(${incomingArticle.title})`)),
    );

    const relatedArticle = alias(wikiArticles, "related_article");
    const related = yield* db.query((d) =>
      d
        .select({
          filePath: relatedArticle.filePath,
          title: relatedArticle.title,
          precis: relatedArticle.precis,
          updatedAt: relatedArticle.updatedAt,
        })
        .from(topicRelated)
        .innerJoin(relatedArticle, eq(relatedArticle.topicId, topicRelated.relatedTopicId))
        .where(
          and(
            eq(topicRelated.topicId, source.topicId),
            gte(topicRelated.sharedDocuments, 2),
            eq(relatedArticle.archived, false),
          ),
        )
        .orderBy(desc(topicRelated.jaccard), asc(sql`lower(${relatedArticle.title})`))
        .limit(RELATED_ARTICLES),
    );

    return {
      outgoing: outgoing.map(wikiOverview),
      incoming: incoming.map(wikiOverview),
      related: related.map(wikiOverview),
    } satisfies LinkedArticles;
  });

export const DocumentsServiceLive = Layer.effect(
  DocumentsService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const storage = yield* ContentStorage;

    const findWiki = (vaultId: Uuid, match: SQL) =>
      vaultFiles
        .vault(vaultId)
        .query((d) => d.select().from(wikiArticles).where(match).limit(1))
        .pipe(
          Effect.map((rows) => {
            const row = first(rows);
            return row === undefined ? undefined : wikiArticle(vaultId, row);
          }),
        );

    const findSource = (vaultId: Uuid, match: SQL) =>
      Effect.gen(function* () {
        const rows = yield* vaultFiles
          .vault(vaultId)
          .query((d) => d.select().from(sourceDocuments).where(match).limit(1));
        const row = first(rows);
        return row === undefined ? undefined : sourceDocument(vaultId, row);
      });

    const readArchivedWiki = (vaultId: Uuid, filePath: string) =>
      Effect.gen(function* () {
        const slug = wikiSlug(filePath.slice(filePath.lastIndexOf("/") + 1));
        const topicRows = yield* vaultFiles
          .vault(vaultId)
          .query((d) => d.select().from(topics).where(eq(topics.slug, slug)).limit(1));
        const topic = first(topicRows);
        if (topic === undefined || topic.articleStatus !== "archived") {
          return undefined;
        }
        const article = yield* findWiki(vaultId, eq(wikiArticles.topicId, topic.topicId));
        if (article === undefined) {
          return undefined;
        }
        const archivedContent = yield* Effect.result(
          storage.readText(vaultOwner(vaultId), article.file_path),
        );
        if (archivedContent._tag === "Failure") {
          return undefined;
        }
        let successorSlug: string | null = null;
        const followed = new Set([topic.topicId]);
        let successorId = topic.supersededBy;
        while (successorId !== null && !followed.has(successorId)) {
          const id = successorId;
          followed.add(id);
          const successor = first(
            yield* vaultFiles.vault(vaultId).query((d) =>
              d
                .select({
                  slug: topics.slug,
                  status: topics.articleStatus,
                  supersededBy: topics.supersededBy,
                })
                .from(topics)
                .where(eq(topics.topicId, id))
                .limit(1),
            ),
          );
          if (successor === undefined) break;
          successorSlug = successor.slug;
          successorId = successor.status === "archived" ? successor.supersededBy : null;
        }
        return {
          article,
          body: stripFrontmatter(archivedContent.success),
          archived: true,
          superseded_by: successorSlug,
        } satisfies DocResponse;
      });

    const readDocument = ({ vaultId }: MemberGrant, path: string) =>
      Effect.gen(function* () {
        const safePath = safeDocumentReadPath(path);
        if (safePath === undefined) {
          return yield* new BadRequest({ detail: `Invalid document path: ${path}` });
        }

        const content = yield* Effect.result(storage.readText(vaultOwner(vaultId), safePath));
        if (content._tag === "Failure") {
          if (safePath.startsWith("wiki/")) {
            const archived = yield* readArchivedWiki(vaultId, safePath);
            if (archived !== undefined) {
              return archived;
            }
          }
          return yield* new NotFound({ detail: `Document not found: ${safePath}` });
        }

        const body = stripFrontmatter(content.success);
        if (safePath.startsWith("wiki/")) {
          const article = yield* findWiki(vaultId, eq(wikiArticles.filePath, safePath));
          if (article !== undefined) {
            return {
              article,
              body,
              archived: false,
              superseded_by: null,
            } satisfies DocResponse;
          }
        } else {
          const article = yield* findSource(vaultId, eq(sourceDocuments.filePath, safePath));
          if (article !== undefined) {
            return {
              article,
              body,
              archived: false,
              superseded_by: null,
            } satisfies DocResponse;
          }
        }

        return yield* new NotFound({ detail: `Document not found: ${safePath}` });
      });

    const readSource = ({ vaultId }: MemberGrant, sourceId: Uuid) =>
      Effect.gen(function* () {
        const article = yield* findSource(vaultId, eq(sourceDocuments.id, sourceId));
        if (article === undefined) {
          return yield* new NotFound({ detail: "Source not found" });
        }
        const content = yield* Effect.result(
          storage.readText(vaultOwner(vaultId), article.file_path),
        );
        if (content._tag === "Failure") {
          return yield* new NotFound({ detail: "Source content not found" });
        }
        return {
          article,
          body: stripFrontmatter(content.success),
          archived: false,
          superseded_by: null,
        } satisfies DocResponse;
      });

    const readChunks = ({ vaultId }: MemberGrant, query: ChunkRangeQuery) =>
      Effect.gen(function* () {
        const rows = yield* chunkRange(
          vaultFiles.vault(vaultId),
          storage,
          vaultId,
          query.path,
          Math.max(0, query.start),
          Math.min(query.end, query.start + MAX_CHUNK_SPAN - 1),
        );
        return rows.map((row) => ({
          path: row.path,
          chunk_index: row.chunkIndex,
          heading: row.heading,
          body: row.body,
          content_hash: row.contentHash,
        }));
      });

    const readLinks = ({ vaultId }: MemberGrant, query: LinkQuery) =>
      Effect.gen(function* () {
        const links = yield* articleLinks(vaultFiles.vault(vaultId), query.path);
        if (links === undefined)
          return yield* new NotFound({ detail: `Not a wiki article: ${query.path}` });
        return links;
      });

    return {
      documentTitles: ({ vaultId }, paths) =>
        vaultFiles.vault(vaultId).query((d) =>
          d
            .select({
              path: sourceDocuments.filePath,
              title: sourceDocuments.title,
              author: sourceDocuments.author,
              precis: sourceDocuments.precis,
            })
            .from(sourceDocuments)
            .where(
              inArray(
                sourceDocuments.filePath,
                paths.filter((path) => path.startsWith("raw/")),
              ),
            )
            .unionAll(
              d
                .select({
                  path: wikiArticles.filePath,
                  title: wikiArticles.title,
                  author: sql<null>`null`.as("author"),
                  precis: wikiArticles.precis,
                })
                .from(wikiArticles)
                .where(
                  inArray(
                    wikiArticles.filePath,
                    paths.filter((path) => path.startsWith("wiki/")),
                  ),
                ),
            ),
        ),
      readDocument,
      readSource,
      readChunks,
      readLinks,
    } satisfies DocumentsServiceShape;
  }),
);
