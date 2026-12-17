import type { Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import { fetchDocumentTitles } from "#lib/api/doc.ts";
import { researchTitles } from "#lib/research-steps.ts";
import type { Exchange, SourceRef } from "#lib/types.ts";

export function useDocumentTitles(
  vaultId: () => Uuid | null,
  selected: () => SourceRef | null,
  exchanges: () => readonly Exchange[] = () => [],
) {
  const known = $derived(researchTitles(exchanges().flatMap((exchange) => exchange.sources)));
  const missing = $derived.by(() => {
    const paths = new Set<string>();
    for (const exchange of exchanges()) {
      if (exchange.status === "running") continue;
      for (const { path } of exchange.citations) if (!known.has(path)) paths.add(path);
    }
    const card = selected();
    if (card && !card.title && !card.full && !known.has(card.label)) paths.add(card.label);
    return [...paths].sort();
  });
  const lookup = createQuery(() => {
    const vault = vaultId();
    const paths = missing;
    return {
      queryKey: ["vault", vault, "document-titles", paths],
      queryFn:
        vault && paths.length
          ? ({ signal }) => run(fetchDocumentTitles(vault, paths), { signal })
          : skipToken,
    };
  });
  return (path: string) => known.get(path) ?? lookup.data?.get(path) ?? null;
}
