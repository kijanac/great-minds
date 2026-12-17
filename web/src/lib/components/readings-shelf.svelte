<script lang="ts">
  import SourceRow from "#lib/components/source-row.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { LoadingState } from "#lib/components/ui/feedback/index.ts";
  import type { ReferenceOverview } from "#lib/api/references.ts";
  import type { Snippet } from "svelte";

  let {
    items,
    find,
    filtered = false,
    loading,
    error,
    hasNextPage,
    fetchingNextPage,
    onLoadMore,
    onOpen,
  }: {
    items: ReferenceOverview[];
    find?: Snippet;
    filtered?: boolean;
    loading: boolean;
    error: string | null;
    hasNextPage: boolean;
    fetchingNextPage: boolean;
    onLoadMore: () => Promise<unknown>;
    onOpen: (reference: ReferenceOverview) => void;
  } = $props();
</script>

{@render find?.()}

{#if loading && items.length === 0}
  <LoadingState inline label="Loading readings…" />
{:else if error && items.length === 0}
  <p class="pt-6 text-center font-serif text-[length:var(--text-body)] text-destructive">
    {error}
  </p>
{:else if items.length === 0 && filtered}
  <p class="text-[length:var(--text-body)] text-warm-faint">No readings match.</p>
{:else if items.length === 0}
  <div class="pt-6 text-center">
    <p class="mb-2 font-serif text-[length:var(--text-body)] text-warm-dim">No readings yet</p>
    <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
      open an article from the web to keep it here
    </p>
  </div>
{:else}
  <div class="space-y-1">
    {#each items as reference (reference.id)}
      <SourceRow source={reference} onOpen={() => onOpen(reference)} />
    {/each}
  </div>
  {#if hasNextPage}
    <div class="mt-6 text-center">
      <Button
        variant="ghost"
        onclick={() => void onLoadMore()}
        disabled={fetchingNextPage}
        class="h-auto px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold-muted hover:bg-transparent hover:text-gold"
      >
        {fetchingNextPage ? "loading…" : "load more"}
      </Button>
    </div>
  {/if}
{/if}
