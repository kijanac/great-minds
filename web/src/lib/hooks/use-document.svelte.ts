import type { Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import {
  fetchLinks,
  readDocument,
  readPersonalDocument,
  readSourceDocument,
} from "#lib/api/doc.ts";

export function useDocument(vaultId: () => Uuid | null, path: () => string | null) {
  return createQuery(() => {
    const vault = vaultId();
    const wanted = path();
    return {
      queryKey: ["vault", vault, "doc", wanted],
      queryFn:
        wanted && vault
          ? ({ signal }: { signal: AbortSignal }) => run(readDocument(vault, wanted), { signal })
          : skipToken,
    };
  });
}

export function useSourceDocument(vaultId: () => Uuid | null, sourceId: () => Uuid | null) {
  return createQuery(() => {
    const vault = vaultId();
    const wanted = sourceId();
    return {
      queryKey: ["vault", vault, "source", wanted],
      queryFn:
        wanted && vault
          ? ({ signal }: { signal: AbortSignal }) =>
              run(readSourceDocument(vault, wanted), { signal })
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
        ? ({ signal }: { signal: AbortSignal }) => run(readPersonalDocument(wanted), { signal })
        : skipToken,
    };
  });
}

export function useArticleLinks(vaultId: () => Uuid | null, path: () => string | null) {
  return createQuery(() => {
    const vault = vaultId();
    const wanted = path();
    return {
      queryKey: ["vault", vault, "links", wanted],
      queryFn:
        wanted?.startsWith("wiki/") && vault
          ? ({ signal }: { signal: AbortSignal }) => run(fetchLinks(vault, wanted), { signal })
          : skipToken,
    };
  });
}
