import { citationsOf, type DocumentTitle, type Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import { fetchDocumentTitles } from "#lib/api/doc.ts";
import { researchTitles } from "#lib/research-steps.ts";
import type { Exchange, SourceRef } from "#lib/types.ts";

export type DocumentLookup = (path: string) => DocumentTitle | null | undefined;

export function useDocumentTitles(
  vaultId: () => Uuid | null,
  selected: () => SourceRef | null,
  exchanges: () => readonly Exchange[] = () => [],
  article: () => string = () => "",
): DocumentLookup {
  const known = $derived(researchTitles(exchanges().flatMap((exchange) => exchange.sources)));
  const sources = $derived(
    citationsOf(article())
      .filter((c) => c.kind === "source")
      .map((c) => c.path),
  );
  const requested = $derived.by(() => {
    const paths = new Set(sources);
    for (const exchange of exchanges()) {
      if (exchange.status === "running") continue;
      for (const { path } of exchange.citations) paths.add(path);
    }
    const card = selected();
    if (card && !card.title && !card.full && !known.has(card.label)) paths.add(card.label);
    return [...paths].sort();
  });
  const lookup = createQuery(() => {
    const vault = vaultId();
    const paths = requested;
    return {
      queryKey: ["vault", vault, "document-titles", paths],
      queryFn:
        vault && paths.length
          ? ({ signal }) => run(fetchDocumentTitles(vault, paths), { signal })
          : skipToken,
    };
  });
  return (path) => {
    const title = known.get(path);
    if (!title && lookup.isLoading && requested.includes(path)) return null;
    const row = lookup.data?.get(path);
    return title ? { path, title, author: row?.author ?? null, precis: row?.precis ?? null } : row;
  };
}
