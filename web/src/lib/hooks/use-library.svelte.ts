import { goto } from "$app/navigation";
import { page } from "$app/state";
import type { SourceDocumentPage, Uuid, WikiArticlePage } from "@great-minds/domain";
import {
  createInfiniteQuery,
  createMutation,
  createQuery,
  skipToken,
  useQueryClient,
  type QueryClient,
} from "@tanstack/svelte-query";
import { untrack } from "svelte";

import { errorMessage, nextPageOffset } from "@great-minds/client";
import { run } from "#lib/api/app.ts";
import {
  deleteSourceDocument,
  fetchSourceDocuments,
  requestSourceDeletion,
} from "#lib/api/sources.ts";
import { requestCompile } from "#lib/api/jobs.ts";
import { fetchWikiArticles, fetchWikiContents } from "#lib/api/wiki.ts";
import { usePanelContent } from "#lib/hooks/use-panel-content.svelte.ts";
import { useVaultDetail } from "#lib/hooks/use-vault.svelte.ts";
import type { SourceRef } from "#lib/types.ts";
import { vaultHref } from "#lib/vault-selection.ts";

const PAGE_SIZE = 50;
export const LIBRARY_ALL = "all";
export const LIBRARY_ARTICLES = "articles";
export const LIBRARY_SOURCES = "sources";

export const invalidateSourceLists = (queryClient: QueryClient, vaultId: Uuid) =>
  queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "library-sources"] });

export function useLibrary(
  vaultId: Uuid | null,
  selectedCard: () => SourceRef | null,
  onSourceDeleted: (sourceId: Uuid) => void,
) {
  const queryClient = useQueryClient();
  let search = $state(page.url.searchParams.get("q") ?? "");
  let actionId = $state<Uuid | null>(null);
  let actionError = $state<string | null>(null);
  let actionNotice = $state<string | null>(null);

  const activeType = $derived(page.url.searchParams.get("type") || LIBRARY_ALL);
  const activeTag = $derived(page.url.searchParams.get("tag") ?? "");
  const searchQuery = $derived(page.url.searchParams.get("q")?.trim() ?? "");
  const sourceType = $derived(
    activeType === LIBRARY_ALL || activeType === LIBRARY_ARTICLES || activeType === LIBRARY_SOURCES
      ? undefined
      : activeType,
  );
  const showContents = $derived(
    activeType === LIBRARY_ALL && activeTag === "" && searchQuery === "",
  );

  $effect(() => {
    const urlSearch = page.url.searchParams.get("q") ?? "";
    if (urlSearch !== untrack(() => search.trim())) search = urlSearch;
  });

  $effect(() => {
    const value = search;
    const timeout = window.setTimeout(() => {
      const normalized = value.trim();
      if (normalized === (page.url.searchParams.get("q") ?? "")) return;
      const params = new URLSearchParams(page.url.search);
      if (normalized) params.set("q", normalized);
      else params.delete("q");
      replaceLibraryUrl(params);
    }, 300);
    return () => window.clearTimeout(timeout);
  });

  const sourceCount = createQuery(() => ({
    queryKey: ["vault", vaultId, "library-sources", "count"],
    queryFn:
      vaultId && showContents
        ? ({ signal }) => run(fetchSourceDocuments(vaultId, { limit: 0 }), { signal })
        : skipToken,
  }));

  const contents = createQuery(() => ({
    queryKey: ["vault", vaultId, "library-contents"],
    queryFn:
      vaultId && showContents
        ? ({ signal }) => run(fetchWikiContents(vaultId), { signal })
        : skipToken,
  }));

  const update = createMutation(() => ({
    mutationFn: (vault: Uuid) => run(requestCompile(vault)),
    onSuccess: (_, vault) =>
      queryClient.invalidateQueries({ queryKey: ["vault", vault, "active-job"] }),
  }));

  const articles = createInfiniteQuery(() => {
    const contains = searchQuery || undefined;
    const tag = activeTag || undefined;
    return {
      queryKey: ["vault", vaultId, "library-articles", searchQuery, activeTag],
      queryFn:
        vaultId && !showContents && activeType !== LIBRARY_SOURCES
          ? ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
              run(
                fetchWikiArticles(vaultId, { contains, tag, limit: PAGE_SIZE, offset: pageParam }),
                { signal },
              )
          : skipToken,
      initialPageParam: 0,
      getNextPageParam: (lastPage: WikiArticlePage) => nextPageOffset(lastPage),
    };
  });

  const sources = createInfiniteQuery(() => {
    const type = sourceType;
    const search = searchQuery || undefined;
    const tag = activeTag || undefined;
    return {
      queryKey: ["vault", vaultId, "library-sources", type ?? LIBRARY_ALL, searchQuery, activeTag],
      queryFn:
        vaultId && !showContents && activeType !== LIBRARY_ARTICLES
          ? ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
              run(
                fetchSourceDocuments(vaultId, {
                  source_type: type,
                  search,
                  tag,
                  limit: PAGE_SIZE,
                  offset: pageParam,
                }),
                { signal },
              )
          : skipToken,
      initialPageParam: 0,
      getNextPageParam: (lastPage: SourceDocumentPage) => nextPageOffset(lastPage),
    };
  });

  const role = useVaultDetail(() => vaultId);
  const panel = usePanelContent(() => vaultId, selectedCard);

  const sourceTotal = $derived(
    (showContents ? sourceCount.data : sources.data?.pages[0])?.pagination.total ?? null,
  );
  // Wiki pin: a wiki article whose title or slug matches the active tag
  // (case-insensitive), surfaced from the already-fetched articles as a
  // distinct synthesis row. Absence is normal.
  const pinArticle = $derived(
    activeTag === ""
      ? null
      : (articles.data?.pages
          .flatMap((result) => result.items)
          .find(
            (article) =>
              article.title.toLowerCase() === activeTag.toLowerCase() ||
              article.slug.toLowerCase() === activeTag.toLowerCase(),
          ) ?? null),
  );

  function replaceLibraryUrl(params: URLSearchParams) {
    const query = params.toString();
    void goto(`/library${query ? `?${query}` : ""}`, {
      replace: true,
      reset: false,
    });
  }

  function showAll() {
    replaceLibraryUrl(new URLSearchParams());
  }

  function chooseType(value: string) {
    const params = new URLSearchParams(page.url.search);
    if (!value || value === LIBRARY_ALL) params.delete("type");
    else params.set("type", value);
    replaceLibraryUrl(params);
  }

  async function act(sourceId: Uuid, work: () => Promise<void>, failure: string) {
    actionId = sourceId;
    actionError = null;
    actionNotice = null;
    try {
      await work();
      return true;
    } catch (error) {
      actionError = errorMessage(error, failure);
      return false;
    } finally {
      actionId = null;
    }
  }

  const deleteSource = async (sourceId: Uuid) => {
    if (vaultId === null) return false;
    return act(
      sourceId,
      async () => {
        await run(deleteSourceDocument(vaultId, sourceId));
        onSourceDeleted(sourceId);
        await invalidateSourceLists(queryClient, vaultId);
      },
      "Failed to delete source",
    );
  };

  const requestDeletion = async (sourceId: Uuid) => {
    if (vaultId === null) return false;
    return act(
      sourceId,
      async () => {
        await run(requestSourceDeletion(vaultId, sourceId));
        actionNotice = "Deletion request submitted.";
      },
      "Failed to request source deletion",
    );
  };

  const startUpdate = () => {
    if (vaultId !== null)
      update.mutate(vaultId, {
        onSuccess: (job) => void goto(vaultHref(`/pipeline/runs/${job.id}`, job.vault_id)),
      });
  };

  return {
    get actionError() {
      return actionError;
    },
    get actionNotice() {
      return actionNotice;
    },
    get actionId() {
      return actionId;
    },
    get activeType() {
      return activeType;
    },
    get activeTag() {
      return activeTag;
    },
    get articleItems() {
      return articles.data?.pages.flatMap((result) => result.items) ?? [];
    },
    articles,
    chooseType,
    contents,
    deleteSource,
    get canUpdate() {
      return role.data?.role === "owner";
    },
    get lastUpdated() {
      const times = (contents.data?.articles ?? []).flatMap((article) =>
        article.updated_at === null ? [] : [article.updated_at.getTime()],
      );
      return times.length === 0 ? null : new Date(Math.max(...times));
    },
    get loading() {
      return articles.isLoading || sources.isLoading;
    },
    panel,
    get pinArticle() {
      return pinArticle;
    },
    requestDeletion,
    showAll,
    get showContents() {
      return showContents;
    },
    get sourceTotal() {
      return sourceTotal;
    },
    update,
    startUpdate,
    get role() {
      return role.data?.role ?? null;
    },
    get search() {
      return search;
    },
    setSearch(value: string) {
      search = value;
    },
    get sourceItems() {
      return sources.data?.pages.flatMap((result) => result.items) ?? [];
    },
    sources,
  };
}

export type LibraryView = ReturnType<typeof useLibrary>;
