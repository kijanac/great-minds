import type { Uuid } from "@great-minds/domain";
import { createQuery, queryOptions, skipToken, useQueryClient } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import {
  type LinkItem,
  fetchLinks,
  readDocument,
  readPersonalDocument,
  readSourceDocument,
} from "#lib/api/doc.ts";
import { vaultHref } from "#lib/vault-selection.ts";

const documentQuery = (vault: Uuid | null, path: string | null) =>
  queryOptions({
    queryKey: ["vault", vault, "doc", path],
    queryFn:
      path && vault
        ? ({ signal }: { signal: AbortSignal }) => run(readDocument(vault, path), { signal })
        : skipToken,
  });

export function useDocument(vaultId: () => Uuid | null, path: () => string | null) {
  return createQuery(() => documentQuery(vaultId(), path()));
}

const overviewKey = (vault: Uuid, path: string) => ["vault", vault, "article-overview", path];

export function useArticleLinksForReader(vault: Uuid | null, path: string | null) {
  const client = useQueryClient();
  const preview =
    vault && path ? client.getQueryData<LinkItem>(overviewKey(vault, path)) : undefined;
  const link = (article: LinkItem) => {
    const path = article.file_path;
    function prepare() {
      if (!vault || client.isFetching({ queryKey: ["vault", vault, "doc"] })) return;
      void client.prefetchQuery({ ...documentQuery(vault, path), retry: false });
    }
    return {
      href: vaultHref(`/doc/${path}`, vault),
      onpointerenter: (event: PointerEvent) => {
        if (event.pointerType === "mouse") prepare();
      },
      onpointerdown: prepare,
      onfocus: prepare,
      onclick: () => {
        if (vault) client.setQueryData(overviewKey(vault, path), article);
      },
    };
  };
  return { link, preview };
}

export type ArticleLink = ReturnType<typeof useArticleLinksForReader>["link"];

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
