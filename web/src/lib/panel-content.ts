import {
  fetchChunks,
  fetchLinks,
  readDocument,
  readPersonalDocument,
  readSourceDocument,
  type DocChunk,
  type LinkedArticles,
} from "#lib/api/doc.ts";
import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

import type { SourceRef } from "#lib/types.ts";

export type PanelContent =
  | { mode: "doc"; body: string; title: string | null }
  | { mode: "chunks"; chunks: readonly DocChunk[]; title: string | null }
  | { mode: "outline"; title: string | null }
  | { mode: "links"; links: LinkedArticles };

export type PanelPlace =
  | { readonly scope: "personal" }
  | { readonly scope: "vault"; readonly vaultId: Uuid };

export const loadPanelContent = (card: SourceRef, place: PanelPlace) =>
  Effect.gen(function* () {
    if (place.scope === "personal") {
      const document = yield* readPersonalDocument(card.label);
      return {
        mode: "doc",
        body: document.body,
        title: document.article.title,
      } satisfies PanelContent;
    }
    const { vaultId } = place;
    if (card.type === "links") {
      const links = yield* fetchLinks(vaultId, card.label);
      return { mode: "links", links } satisfies PanelContent;
    }

    const source =
      card.type === "raw" && card.document_id !== null
        ? yield* readSourceDocument(vaultId, card.document_id)
        : null;
    const path = source?.article.file_path ?? card.label;
    const title = source?.article.title ?? null;

    if (card.ranges?.length && !card.full) {
      const chunks = yield* Effect.forEach(
        card.ranges,
        ({ start, end }) => fetchChunks(vaultId, path, start, end),
        { concurrency: "unbounded" },
      );
      const unique = new Map(chunks.flat().map((chunk) => [chunk.chunk_index, chunk]));
      return {
        mode: "chunks",
        title,
        chunks: [...unique.values()].sort((a, b) => a.chunk_index - b.chunk_index),
      } satisfies PanelContent;
    }
    if (card.outline && !card.full) return { mode: "outline", title } satisfies PanelContent;

    const document = source ?? (yield* readDocument(vaultId, path));
    return {
      mode: "doc",
      body: document.body,
      title: document.article.title,
    } satisfies PanelContent;
  });
