<script lang="ts">
  import ArticleRow from "#lib/components/article-row.svelte";
  import SourceRow from "#lib/components/source-row.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { LoadingState, ErrorState } from "#lib/components/ui/feedback/index.ts";
  import {
    LIBRARY_ALL,
    LIBRARY_ARTICLES,
    type LibraryView,
  } from "#lib/hooks/use-library.svelte.ts";

  let { library }: { library: LibraryView } = $props();
  const { articleLink, activeType, articles, sources } = $derived(library);
  const all = $derived(activeType === LIBRARY_ALL);

  // The synthesis pin is a presentation-layer match on the active tag; it is
  // rendered as its own first row and excluded from the ordinary lists so it
  // never appears twice.
  const tag = $derived(library.activeTag.toLowerCase());
  const pin = $derived(
    tag
      ? library.articleItems.find(
          (article) => article.title.toLowerCase() === tag || article.slug.toLowerCase() === tag,
        )
      : undefined,
  );
  const failed = $derived(
    [articles, sources].filter((query) => query.isEnabled && query.isLoadingError),
  );
  const empty = $derived(library.articleItems.length === 0 && library.sourceItems.length === 0);
  const articleItems = $derived(
    pin
      ? library.articleItems.filter((article) => article.file_path !== pin.file_path)
      : library.articleItems,
  );
</script>

{#snippet more(query: LibraryView["articles"] | LibraryView["sources"], label: string)}
  {#if query.hasNextPage}
    <div class={activeType === LIBRARY_ARTICLES ? "mt-6 text-center" : "mt-4 text-center"}>
      <Button
        variant="ghost"
        onclick={() => void query.fetchNextPage()}
        disabled={query.isFetchingNextPage}
        class="h-auto px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold-muted hover:bg-transparent hover:text-gold"
      >
        {query.isFetchingNextPage ? "loading…" : all ? `load more ${label}` : "load more"}
      </Button>
    </div>
  {/if}
{/snippet}

{#if pin}
  <section class="mb-10">
    <div class="mb-2 flex items-center gap-2">
      <span
        class="rounded-sm border border-gold-dim bg-gold/10 px-2 py-0.5 font-mono text-[10px] tracking-[0.1em] text-gold uppercase"
      >
        synthesis
      </span>
      <span
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost lowercase"
      >
        tag · {library.activeTag}
      </span>
    </div>
    <div class="rounded-sm border border-gold-dim/40 bg-gold/[0.03] px-1 py-1">
      <ArticleRow article={pin} {articleLink} />
    </div>
  </section>
{/if}

{#if library.actionNotice}
  <p class="mb-3 px-3 font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-gold-muted">
    {library.actionNotice}
  </p>
{/if}
{#if library.actionError}
  <p
    class="mb-3 px-3 font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-destructive"
  >
    {library.actionError}
  </p>
{/if}

{#if failed.length > 0}
  <ErrorState
    message="Couldn’t load the library results."
    onRetry={() => {
      for (const query of failed) void query.refetch();
    }}
  />
{/if}
{#if (articles.isLoading || sources.isLoading) && empty}
  <LoadingState inline label="Searching the library…" />
{:else if empty && failed.length === 0}
  <div class="pt-8 text-center">
    <p class="mb-2 font-serif text-[length:var(--text-body)] text-warm-dim">
      {library.search
        ? "No library items match your search"
        : library.activeTag
          ? "No library items carry this tag"
          : "No library items yet"}
    </p>
    {#if !library.search && !library.activeTag}
      <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
        add sources to build your library
      </p>
    {/if}
  </div>
{:else}
  {#if (all || activeType === LIBRARY_ARTICLES) && articleItems.length > 0}
    <section class:mb-10={all}>
      {#if all}
        <h2
          class="mb-3 font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase"
        >
          articles
        </h2>
      {/if}
      <div class="space-y-1">
        {#each articleItems as article (article.file_path)}
          <ArticleRow {article} {articleLink} />
        {/each}
      </div>
      {@render more(articles, "articles")}
    </section>
  {/if}

  {#if activeType !== LIBRARY_ARTICLES && library.sourceItems.length > 0}
    <section class="mb-10">
      {#if all}
        <h2
          class="mb-3 font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase"
        >
          sources
        </h2>
      {/if}
      <div class="space-y-1">
        {#each library.sourceItems as source (source.id)}
          <SourceRow
            {source}
            role={library.vault?.role ?? null}
            busy={library.actionId === source.id}
            onOpen={() => library.openSource(source.id)}
            onDeleteSource={library.deleteSource}
            onRequestDeletion={library.requestDeletion}
          />
        {/each}
      </div>
      {@render more(sources, "sources")}
    </section>
  {/if}
{/if}
