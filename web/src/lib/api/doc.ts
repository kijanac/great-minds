import {
  type Chunk,
  type DerivedExtras,
  type DocResponse,
  documentTitleBatchSize,
  type LinkedArticles,
  type ReferenceOverview,
  type SourceDocument,
  type Uuid,
  type WikiArticle,
  type WikiArticleOverview,
} from "@great-minds/domain";

import { Effect } from "effect";

import { api } from "./app";

export type { Chunk, DocResponse, LinkedArticles, SourceDocument, WikiArticle };

export type DocChunk = Chunk;
export type LinkItem = WikiArticleOverview;
export type ReferenceArticle = ReferenceOverview & { kind: "reference" };
export type Article = SourceDocument | WikiArticle | ReferenceArticle;
export type DocumentScope = "vault" | "personal";
export type PersonalDocumentResponse = {
  article: ReferenceArticle;
  body: string;
  archived: false;
  superseded_by: null;
};

export type ArticleMeta = {
  readonly title: string | null;
  readonly author: string | null;
  readonly published_date: string | null;
  readonly url: string | null;
  readonly origin: string | null;
  readonly genre: string | null;
  readonly precis: string | null;
  readonly source_type: string | null;
  readonly tags: readonly string[];
  readonly derived_extras: DerivedExtras;
};

export function articleMeta(article: Article): ArticleMeta {
  if (article.kind !== "source") {
    return {
      title: article.title,
      author: article.kind === "reference" ? article.author : null,
      published_date: article.kind === "reference" ? article.published : null,
      url: article.kind === "reference" ? article.url : null,
      origin: article.kind === "reference" ? article.origin : null,
      genre: null,
      precis: article.kind === "wiki" ? article.precis || null : null,
      source_type: null,
      tags: [],
      derived_extras: {},
    };
  }
  return {
    title: article.title,
    author: article.author,
    published_date: article.published_date,
    url: article.url,
    origin: article.origin,
    genre: article.genre,
    precis: article.precis,
    source_type: article.source_type,
    tags: article.tags,
    derived_extras: article.derived_extras,
  };
}

export const fetchDocumentTitles = (vaultId: Uuid, paths: readonly string[]) =>
  Effect.gen(function* () {
    const titles = new Map<string, string>();
    for (let i = 0; i < paths.length; i += documentTitleBatchSize) {
      const rows = yield* api.documents.documentTitles({
        params: { vault_id: vaultId },
        payload: { paths: paths.slice(i, i + documentTitleBatchSize) },
      });
      for (const { path, title } of rows) if (title?.trim()) titles.set(path, title);
    }
    return titles;
  });

export const readDocument = (vaultId: Uuid, path: string) =>
  api.documents.resolveDocument({ params: { vault_id: vaultId }, query: { path } });

export const readSourceDocument = (vaultId: Uuid, sourceId: Uuid) =>
  api.documents.readSource({ params: { vault_id: vaultId, source_id: sourceId } });

export const readPersonalDocument = (path: string) =>
  api.refs.resolveReference({ query: { path } }).pipe(
    Effect.map((data): PersonalDocumentResponse => ({
      article: { kind: "reference", ...data.reference },
      body: data.body,
      archived: false,
      superseded_by: null,
    })),
  );

export const fetchChunks = (vaultId: Uuid, path: string, start: number, end: number) =>
  api.documents.readChunks({ params: { vault_id: vaultId }, query: { path, start, end } });

export const fetchLinks = (vaultId: Uuid, path: string) =>
  api.documents.readLinks({ params: { vault_id: vaultId }, query: { path } });
