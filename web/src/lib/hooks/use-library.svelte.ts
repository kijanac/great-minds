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
import { useActiveJobs } from "#lib/hooks/use-active-job.svelte.ts";
import { useArticleLinksForReader } from "#lib/hooks/use-document.svelte.ts";
import { useMe } from "#lib/hooks/use-me.svelte.ts";
import { useVaults } from "#lib/hooks/use-vault.svelte.ts";
import { vaultHref } from "#lib/vault-selection.ts";

const PAGE_SIZE = 50;
export const LIBRARY_ALL = "all";
export const LIBRARY_ARTICLES = "articles";
export const LIBRARY_SOURCES = "sources";

export const invalidateSourceLists = (queryClient: QueryClient, vaultId: Uuid) =>
  queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "library-sources"] });

export function useLibrary(vaultId: Uuid) {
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
    queryFn: showContents
      ? ({ signal }) => run(fetchSourceDocuments(vaultId, { limit: 0 }), { signal })
      : skipToken,
  }));

  const contents = createQuery(() => ({
    queryKey: ["vault", vaultId, "library-contents"],
    queryFn: showContents ? ({ signal }) => run(fetchWikiContents(vaultId), { signal }) : skipToken,
  }));

  const update = createMutation(() => ({
    mutationFn: () => run(requestCompile(vaultId)),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["vault", vaultId, "active-job"] }),
  }));

  const articles = createInfiniteQuery(() => {
    const contains = searchQuery || undefined;
    const tag = activeTag || undefined;
    return {
      queryKey: ["vault", vaultId, "library-articles", searchQuery, activeTag],
      queryFn:
        !showContents && activeType !== LIBRARY_SOURCES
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
        !showContents && activeType !== LIBRARY_ARTICLES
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

  const me = useMe();
  const activeJobs = useActiveJobs(() => vaultId);
  const vaults = useVaults();
  const vault = $derived(vaults.data?.find((entry) => entry.id === vaultId));

  const sourceTotal = $derived(
    (showContents ? sourceCount.data : sources.data?.pages[0])?.pagination.total ?? null,
  );
  const articleItems = $derived(
    articles.isEnabled ? (articles.data?.pages.flatMap((page) => page.items) ?? []) : [],
  );
  const sourceItems = $derived(
    sources.isEnabled ? (sources.data?.pages.flatMap((page) => page.items) ?? []) : [],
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

  function showSources() {
    const params = new URLSearchParams(page.url.search);
    params.set("type", LIBRARY_SOURCES);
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

  const deleteSource = (sourceId: Uuid) =>
    act(
      sourceId,
      async () => {
        await run(deleteSourceDocument(vaultId, sourceId));
        await invalidateSourceLists(queryClient, vaultId);
      },
      "Failed to delete source",
    );

  const requestDeletion = (sourceId: Uuid) =>
    act(
      sourceId,
      async () => {
        await run(requestSourceDeletion(vaultId, sourceId));
        actionNotice = "Deletion request submitted.";
      },
      "Failed to request source deletion",
    );

  return {
    articleLink: useArticleLinksForReader(vaultId, null).link,
    openSource: (id: Uuid) => void goto(vaultHref(`/source/${id}`, vaultId)),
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
      return articleItems;
    },
    articles,
    showSources,
    contents,
    deleteSource,
    get vault() {
      return vault;
    },
    get opening() {
      return (
        (showContents && contents.isPending) ||
        (vault?.role === "owner" && activeJobs.query.isLoading)
      );
    },
    get locked() {
      return !me.canUseModels;
    },
    get pipelineHref() {
      return activeJobs.href;
    },
    get lastUpdated() {
      const times = (contents.data?.articles ?? []).flatMap((article) =>
        article.updated_at === null ? [] : [article.updated_at.getTime()],
      );
      return times.length === 0 ? null : new Date(Math.max(...times));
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
    startUpdate: () =>
      update.mutate(undefined, {
        onSuccess: (job) => void goto(vaultHref(`/pipeline/runs/${job.id}`, job.vault_id)),
      }),
    get search() {
      return search;
    },
    setSearch(value: string) {
      search = value;
    },
    get sourceItems() {
      return sourceItems;
    },
    sources,
  };
}

export type LibraryView = ReturnType<typeof useLibrary>;
