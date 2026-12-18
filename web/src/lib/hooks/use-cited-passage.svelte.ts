import { citedPassage, type Citation, type Uuid } from "@great-minds/domain";
import { run } from "#lib/api/app.ts";
import { fetchChunks, type DocChunk } from "#lib/api/doc.ts";

export function useCitedPassage(vault: () => Uuid | null, selected: () => Citation | null) {
  let current = $state.raw<DocChunk | null | "loading">(null);
  const cache = new Map<string, DocChunk>();
  $effect(() => {
    const id = vault();
    const citation = selected();
    const index = citation && citedPassage(citation.href);
    if (!id || !citation || index === null) {
      current = null;
      return;
    }
    const key = `${id}:${citation.href}`;
    const cached = cache.get(key);
    if (cached) {
      current = cached;
      return;
    }
    const abort = new AbortController();
    current = "loading";
    void run(fetchChunks(id, citation.path, index, index), { signal: abort.signal }).then(
      (rows) => {
        if (abort.signal.aborted) return;
        current = rows[0] ?? null;
        if (current) cache.set(key, current);
      },
      () => {
        if (!abort.signal.aborted) current = null;
      },
    );
    return () => abort.abort();
  });
  return {
    get current() {
      return current;
    },
  };
}
