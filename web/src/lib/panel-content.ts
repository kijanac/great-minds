import {
  fetchChunks,
  fetchLinks,
  readDocument,
  readPersonalDocument,
  readSourceDocument,
  type DocumentScope,
  type DocChunk,
  type LinkedArticles,
} from "#lib/api/doc.ts";
import type { Uuid } from "@great-minds/domain";

import type { SourceRef } from "#lib/types.ts";

export type PanelContent =
  | { mode: "doc"; body: string }
  | { mode: "chunks"; chunks: readonly DocChunk[] }
  | { mode: "outline" }
  | { mode: "links"; links: LinkedArticles };

export type PanelPlace =
  | { readonly scope: "personal" }
  | { readonly scope: "vault"; readonly vaultId: Uuid };

export const panelPlace = (scope: DocumentScope, vaultId: Uuid | null): PanelPlace | null =>
  scope === "personal" ? { scope } : vaultId === null ? null : { scope, vaultId };

export async function loadPanelContent(
  card: SourceRef,
  place: PanelPlace,
  signal?: AbortSignal,
): Promise<PanelContent> {
  if (place.scope === "personal") {
    const document = await readPersonalDocument(card.label, signal);
    return { mode: "doc", body: document.body };
  }
  const { vaultId } = place;
  if (card.type === "links") {
    return { mode: "links", links: await fetchLinks(vaultId, card.label, signal) };
  }

  const source =
    card.type === "raw" && card.document_id !== null
      ? await readSourceDocument(vaultId, card.document_id, signal)
      : null;
  const path = source?.article.file_path ?? card.label;

  if (card.ranges?.length && !card.full) {
    const groups = await Promise.all(
      card.ranges.map((range) => fetchChunks(vaultId, path, range.start, range.end, signal)),
    );
    const chunks = new Map(groups.flat().map((chunk) => [chunk.chunk_index, chunk]));
    return {
      mode: "chunks",
      chunks: [...chunks.values()].sort((a, b) => a.chunk_index - b.chunk_index),
    };
  }
  if (card.outline === true && !card.full) return { mode: "outline" };

  const document = source ?? (await readDocument(vaultId, path, signal));
  return { mode: "doc", body: document.body };
}
