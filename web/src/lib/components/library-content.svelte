<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import Search from "@lucide/svelte/icons/search";
  import type { Snippet } from "svelte";

  import LibraryContents from "#lib/components/library-contents.svelte";
  import VaultLibraryShelf from "#lib/components/vault-library-shelf.svelte";
  import { LIBRARY_ALL, type LibraryView } from "#lib/hooks/use-library.svelte.ts";

  let {
    library,
    updatedSinceVisit,
    feed,
  }: {
    library: LibraryView;
    updatedSinceVisit: boolean;
    feed?: Snippet;
  } = $props();

  const contentsOrSearch = $derived(library.activeType === LIBRARY_ALL && library.activeTag === "");
  const viewing = $derived(
    library.activeTag ? `tagged “${library.activeTag}”` : library.activeType,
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
  {#if contentsOrSearch}
    <LibraryContents {feed} {search} {library} {updatedSinceVisit} />
  {:else}
    <div class="mb-8 flex items-center gap-3">
      <button
        type="button"
        onclick={library.showAll}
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
  {/if}
  {#if !library.showContents}
    <div class:mt-8={contentsOrSearch}>
      <VaultLibraryShelf {library} />
    </div>
  {/if}
</main>
