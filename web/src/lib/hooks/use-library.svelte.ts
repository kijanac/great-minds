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

import { errorMessage } from "@great-minds/client";
import { nextPageOffset } from "@great-minds/client";
import {
  deleteSourceDocument,
  fetchSourceDocuments,
  requestSourceDeletion,
} from "#lib/api/sources.ts";
import { requestCompile } from "#lib/api/jobs.ts";
import { fetchWikiArticles, fetchWikiContents } from "#lib/api/wiki.ts";
import { usePanelContent } from "#lib/hooks/use-panel-content.svelte.ts";
import { activeVault, useVaultDetail } from "#lib/hooks/use-vault.svelte.ts";
import type { SourceRef } from "#lib/types.ts";

const PAGE_SIZE = 50;
export const LIBRARY_ALL = "all";
export const LIBRARY_ARTICLES = "articles";
export const LIBRARY_SOURCES = "sources";

export function invalidateSourceLists(queryClient: QueryClient, vaultId: Uuid | null) {
  return Promise.all(
    ["library-sources", "library-source-count"].map((list) =>
      queryClient.invalidateQueries({ queryKey: ["vault", vaultId, list] }),
    ),
  );
}

export function useLibrary(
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

  const sourceCount = createQuery(() => {
    const vaultId = activeVault.id;
    return {
      queryKey: ["vault", vaultId, "library-source-count"],
      queryFn:
        vaultId && showContents
          ? ({ signal }: { signal: AbortSignal }) =>
              fetchSourceDocuments(vaultId, { limit: 0 }, signal)
          : skipToken,
    };
  });

  const contents = createQuery(() => {
    const vaultId = activeVault.id;
    return {
      queryKey: ["vault", vaultId, "library-contents"],
      queryFn:
        vaultId && showContents
          ? async ({ signal }: { signal: AbortSignal }) => {
              const contents = await fetchWikiContents(vaultId, signal);
              return { all: contents.articles, startHere: contents.start_here };
            }
          : skipToken,
    };
  });

  const update = createMutation(() => ({
    mutationFn: (vaultId: Uuid) => requestCompile(vaultId),
    onSuccess: async (job, vaultId) => {
      await queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "active-job"] });
      await goto(`/pipeline/runs/${job.id}`);
    },
  }));

  const articles = createInfiniteQuery(() => {
    const vaultId = activeVault.id;
    const contains = searchQuery || undefined;
    const tag = activeTag || undefined;
    return {
      queryKey: ["vault", vaultId, "library-articles", searchQuery, activeTag],
      queryFn:
        vaultId && !showContents && activeType !== LIBRARY_SOURCES
          ? ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
              fetchWikiArticles(
                vaultId,
                { contains, tag, limit: PAGE_SIZE, offset: pageParam },
                signal,
              )
          : skipToken,
      initialPageParam: 0,
      getNextPageParam: (lastPage: WikiArticlePage) => nextPageOffset(lastPage),
    };
  });

  const sources = createInfiniteQuery(() => {
    const vaultId = activeVault.id;
    const type = sourceType;
    const search = searchQuery || undefined;
    const tag = activeTag || undefined;
    return {
      queryKey: ["vault", vaultId, "library-sources", type ?? LIBRARY_ALL, searchQuery, activeTag],
      queryFn:
        vaultId && !showContents && activeType !== LIBRARY_ARTICLES
          ? ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
              fetchSourceDocuments(
                vaultId,
                { source_type: type, search, tag, limit: PAGE_SIZE, offset: pageParam },
                signal,
              )
          : skipToken,
      initialPageParam: 0,
      getNextPageParam: (lastPage: SourceDocumentPage) => nextPageOffset(lastPage),
    };
  });

  const role = useVaultDetail(() => activeVault.id);

  const panel = usePanelContent(() => activeVault.id, selectedCard);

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

  const deleteSource = (sourceId: Uuid) => {
    const vaultId = activeVault.id;
    if (vaultId === null) return Promise.resolve(false);
    return act(
      sourceId,
      async () => {
        await deleteSourceDocument(vaultId, sourceId);
        onSourceDeleted(sourceId);
        await invalidateSourceLists(queryClient, vaultId);
      },
      "Failed to delete source",
    );
  };

  const requestDeletion = (sourceId: Uuid) => {
    const vaultId = activeVault.id;
    if (vaultId === null) return Promise.resolve(false);
    return act(
      sourceId,
      async () => {
        await requestSourceDeletion(vaultId, sourceId);
        actionNotice = "Deletion request submitted.";
      },
      "Failed to request source deletion",
    );
  };

  const startUpdate = () => {
    const vaultId = activeVault.id;
    if (vaultId !== null) update.mutate(vaultId);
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
      const times = (contents.data?.all ?? []).flatMap((article) =>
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
