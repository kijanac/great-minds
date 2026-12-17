<script lang="ts">
  import type { Uuid } from "@great-minds/domain";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Search from "@lucide/svelte/icons/search";
  import type { Snippet } from "svelte";

  import LibraryContents from "#lib/components/library-contents.svelte";
  import VaultLibraryShelf from "#lib/components/vault-library-shelf.svelte";
  import { errorMessage } from "@great-minds/client";
  import { LIBRARY_ALL, LIBRARY_SOURCES, type LibraryView } from "#lib/hooks/use-library.svelte.ts";
  import type { ArticleLink } from "#lib/hooks/use-document.svelte.ts";
  import type { SourceDocumentSummary } from "#lib/types.ts";

  type LibraryActions = {
    chooseType: (value: string) => void;
    showAll: () => void;
    articleLink: ArticleLink;
    openSource: (source: SourceDocumentSummary) => void;
    deleteSource: (sourceId: Uuid) => Promise<boolean>;
    requestDeletion: (sourceId: Uuid) => Promise<boolean>;
  };

  let {
    library,
    actions,
    updatedSinceVisit,
    vaultName,
    feed,
  }: {
    library: LibraryView;
    actions: LibraryActions;
    updatedSinceVisit: boolean;
    vaultName: string;
    feed?: Snippet;
  } = $props();

  const contentsOrSearch = $derived(library.activeType === LIBRARY_ALL && library.activeTag === "");
  const viewing = $derived(
    library.activeTag
      ? `tagged “${library.activeTag}”`
      : library.activeType === LIBRARY_SOURCES
        ? "sources"
        : library.activeType,
  );
</script>

<main class="mx-auto max-w-[740px] px-4 pt-8 pb-24 md:px-10">
  {#snippet search()}
    <label
      class="mt-[30px] mb-10 flex items-center gap-2.5 border-b border-ink-subtle text-muted-foreground focus-within:border-ink-border"
    >
      <Search class="size-3.5 shrink-0" />
      <input
        type="search"
        value={library.search}
        oninput={(event) => library.setSearch(event.currentTarget.value)}
        onkeydown={(event) => {
          if (event.key === "Escape") library.setSearch("");
        }}
        placeholder="Search the library"
        class="min-w-0 flex-1 border-0 bg-transparent py-2.5 font-serif text-[length:var(--text-small)] text-warm italic caret-gold outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
    </label>
  {/snippet}
  {#snippet results()}
    <div class="mt-8">
      <VaultLibraryShelf
        {library}
        articleLink={actions.articleLink}
        onOpenSource={actions.openSource}
        onDeleteSource={actions.deleteSource}
        onRequestDeletion={actions.requestDeletion}
      />
    </div>
  {/snippet}

  {#if contentsOrSearch}
    <LibraryContents
      {vaultName}
      {feed}
      {search}
      results={library.showContents ? undefined : results}
      articles={library.contents.data?.articles ?? []}
      startHere={library.contents.data?.start_here ?? []}
      loading={library.contents.isPending}
      error={library.contents.error
        ? errorMessage(library.contents.error, "The contents could not load.")
        : null}
      lastUpdated={library.lastUpdated}
      sourceTotal={library.sourceTotal}
      {updatedSinceVisit}
      canUpdate={library.canUpdate}
      updating={library.update.isPending}
      updateError={library.update.error
        ? errorMessage(library.update.error, "Couldn’t start an update.")
        : null}
      articleLink={actions.articleLink}
      onRetry={() => void library.contents.refetch()}
      onSources={() => actions.chooseType(LIBRARY_SOURCES)}
      onUpdate={library.startUpdate}
    />
  {:else}
    <div class="mb-8 flex items-center gap-3">
      <button
        type="button"
        onclick={actions.showAll}
        class="inline-flex items-center gap-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-gold-muted hover:text-gold"
      >
        <ArrowLeft size={12} aria-hidden="true" />
        contents
      </button>
      <span
        class="min-w-0 truncate font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-warm-ghost"
        >{viewing}</span
      >
    </div>

    <VaultLibraryShelf
      {library}
      articleLink={actions.articleLink}
      onOpenSource={actions.openSource}
      onDeleteSource={actions.deleteSource}
      onRequestDeletion={actions.requestDeletion}
    />
  {/if}
</main>
