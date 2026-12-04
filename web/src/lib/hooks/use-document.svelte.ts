import type { Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import {
  fetchLinks,
  readDocument,
  readPersonalDocument,
  readSourceDocument,
} from "#lib/api/doc.ts";
import { activeVault } from "#lib/hooks/use-vault.svelte.ts";

export function useDocument(path: () => string | null) {
  return createQuery(() => {
    const wanted = path();
    return {
      queryKey: ["vault", activeVault.id, "doc", wanted],
      queryFn:
        wanted && activeVault.id
          ? ({ signal }: { signal: AbortSignal }) => readDocument(wanted, signal)
          : skipToken,
    };
  });
}

export function useSourceDocument(sourceId: () => Uuid | null) {
  return createQuery(() => {
    const wanted = sourceId();
    return {
      queryKey: ["vault", activeVault.id, "source", wanted],
      queryFn:
        wanted && activeVault.id
          ? ({ signal }: { signal: AbortSignal }) => readSourceDocument(wanted, signal)
          : skipToken,
    };
  });
}

export const personalDocumentKey = (path: string | null) => ["me", "ref", path] as const;

export function usePersonalDocument(path: () => string | null) {
  return createQuery(() => {
    const wanted = path();
    return {
      queryKey: personalDocumentKey(wanted),
      queryFn: wanted
        ? ({ signal }: { signal: AbortSignal }) => readPersonalDocument(wanted, signal)
        : skipToken,
    };
  });
}

export function useArticleLinks(path: () => string | null) {
  return createQuery(() => {
    const wanted = path();
    return {
      queryKey: ["vault", activeVault.id, "links", wanted],
      queryFn:
        wanted?.startsWith("wiki/") && activeVault.id
          ? ({ signal }: { signal: AbortSignal }) => fetchLinks(wanted, signal)
          : skipToken,
    };
  });
}
