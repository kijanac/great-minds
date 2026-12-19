<script lang="ts">
  import type { Snippet } from "svelte";

  import { Button } from "#lib/components/ui/button/index.ts";
  import VaultRoll from "#lib/components/vault-roll.svelte";
  import VaultSwitcher from "#lib/components/vault-switcher.svelte";
  import { LoadingState, ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { errorMessage } from "@great-minds/client";
  import type { LibraryView } from "#lib/hooks/use-library.svelte.ts";
  import type { WikiArticleOverview } from "#lib/types.ts";
  import { formatShortDate } from "#lib/utils.ts";

  let {
    feed,
    search,
    library,
    updatedSinceVisit,
  }: {
    feed?: Snippet;
    search: Snippet;
    library: LibraryView;
    updatedSinceVisit: boolean;
  } = $props();

  const { contents, update, articleLink, lastUpdated, sourceTotal, vault } = $derived(library);
  const articles = $derived(contents.data?.articles ?? []);
  const startHere = $derived(contents.data?.start_here ?? []);

  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ block: "start" });
  const sortKey = (title: string) => title.replace(/^(the|a|an)\s+/i, "").toLocaleLowerCase();
  const letterOf = (title: string) => {
    const first = sortKey(title).charAt(0).toLocaleUpperCase();
    return /\p{L}/u.test(first) ? first : "#";
  };
  const letters = $derived.by(() => {
    const groups = new Map<string, WikiArticleOverview[]>();
    for (const article of articles.toSorted((left, right) =>
      sortKey(left.title).localeCompare(sortKey(right.title)),
    )) {
      const letter = letterOf(article.title);
      groups.set(letter, [...(groups.get(letter) ?? []), article]);
    }
    return [...groups].toSorted(([left], [right]) =>
      left === "#" ? 1 : right === "#" ? -1 : left.localeCompare(right),
    );
  });
</script>

<div id="contents-top" class="scroll-mt-4">
  {#if updatedSinceVisit}
    <p
      class="mb-6 border-l-2 border-gold-dim py-1 pl-3 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-faint"
    >
      The library was updated since your last visit.
    </p>
  {/if}

  <div class="mb-2 flex items-start justify-between gap-4">
    <div class="min-w-0">
      <h1 class="editorial-title text-warm">
        <VaultRoll name={vault?.name ?? ""} />
      </h1>
      <div class="flex flex-wrap items-center gap-x-4">
        <VaultSwitcher label="switch vault" />
        {#if vault?.role === "owner"}
          <a
            href={`/vaults/${vault.id}/settings`}
            class="inline-flex min-h-8 items-center font-mono text-[length:var(--text-chrome)] text-muted-foreground hover:text-gold"
            >vault settings</a
          >
        {/if}
      </div>
    </div>
    {#if vault?.role === "owner"}
      <Button
        variant="outline"
        size="sm"
        onclick={library.startUpdate}
        disabled={update.isPending || library.locked}
        class="min-h-9 rounded-sm disabled:opacity-45 border-gold-dim font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold uppercase hover:bg-gold/10"
      >
        {update.isPending ? "starting…" : "update"}
      </Button>
    {/if}
  </div>
  {#if update.error}
    <p class="mb-2 font-mono text-[length:var(--text-chrome)] text-destructive">
      {errorMessage(update.error, "Couldn’t start an update.")}
    </p>
  {/if}
  <p class="mb-9 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
    {#if sourceTotal === null || contents.isPending}
      &nbsp;
    {:else}
      {#if lastUpdated}Last updated {formatShortDate(lastUpdated)} ·{" "}
      {/if}<button
        type="button"
        onclick={library.showSources}
        class="text-warm-faint underline decoration-ink-border underline-offset-[3px] hover:text-warm-dim"
        >{sourceTotal.toLocaleString("en-US")} sources</button
      >
    {/if}
  </p>
  {@render feed?.()}
  {@render search()}
</div>

{#if library.showContents}
  {#if contents.isPending}
    <LoadingState inline label="Opening library…" />
  {:else if contents.error && articles.length === 0}
    <ErrorState
      message={errorMessage(contents.error, "The contents could not load.")}
      onRetry={() => void contents.refetch()}
    />
  {:else if articles.length === 0}
    <div class="pt-6 text-center">
      <p class="mb-2 font-serif text-[length:var(--text-body)] text-warm-dim">No articles yet</p>
      <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
        add sources, then update to write the library
      </p>
    </div>
  {:else}
    {#if startHere.length > 0}
      <section class="mb-12">
        <h2 class="mb-3 text-heading leading-snug tracking-tight text-gold italic">Start here</h2>
        <ol>
          {#each startHere as article, index (article.file_path)}
            <li class="border-t border-ink-subtle">
              <a
                {...articleLink(article)}
                class="group flex w-full gap-4 py-4 text-left focus-visible:outline-none"
              >
                <span
                  class="mt-1 w-4 shrink-0 font-mono text-[length:var(--text-chrome)] text-gold-dim"
                  >{index + 1}</span
                >
                <span class="min-w-0">
                  <span
                    class="block font-serif text-[length:var(--text-body)] leading-snug text-warm group-hover:text-gold group-focus-visible:text-gold [overflow-wrap:anywhere]"
                    >{article.title}</span
                  >
                  {#if article.precis}
                    <span
                      class="mt-1.5 block font-serif text-[length:var(--text-small)] leading-[1.75] text-warm-faint"
                      >{article.precis}</span
                    >
                  {/if}
                </span>
              </a>
            </li>
          {/each}
        </ol>
      </section>
    {/if}

    <section>
      <h2 class="mb-3 text-heading leading-snug tracking-tight text-gold italic">All articles</h2>
      <nav
        aria-label="jump to letter"
        class="mb-2 flex flex-wrap gap-x-3 gap-y-1 border-y border-ink-subtle py-2.5 font-mono text-[length:var(--text-caption)] text-gold-muted"
      >
        {#each letters as [letter] (letter)}
          <button
            type="button"
            onclick={() => jump(`letter-${letter}`)}
            class="px-0.5 hover:text-gold">{letter}</button
          >
        {/each}
      </nav>
      {#each letters as [letter, group] (letter)}
        <div id={`letter-${letter}`} class="scroll-mt-4">
          <h3
            class="mt-7 mb-1.5 flex items-baseline justify-between font-mono text-[length:var(--text-caption)] tracking-[0.14em] text-gold"
          >
            {letter}
            <button
              type="button"
              onclick={() => jump("contents-top")}
              class="text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost hover:text-warm-faint"
              >↑ top</button
            >
          </h3>
          {#each group as article (article.file_path)}
            <a
              {...articleLink(article)}
              class="group block w-full border-t border-ink-subtle py-2.5 text-left"
            >
              <span
                class="block font-serif text-[length:var(--text-body)] leading-snug text-warm-dim group-hover:text-warm group-focus-visible:text-warm [overflow-wrap:anywhere]"
                >{article.title}</span
              >
              {#if article.precis}
                <span
                  class="mt-1 line-clamp-2 font-serif text-[length:var(--text-small)] leading-[1.65] text-warm-ghost"
                  >{article.precis}</span
                >
              {/if}
            </a>
          {/each}
        </div>
      {/each}
    </section>
  {/if}
{/if}
