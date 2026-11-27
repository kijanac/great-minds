<script lang="ts">
  import { goto } from "$app/navigation";
  import Search from "@lucide/svelte/icons/search";

  import PageHeader from "#lib/components/page-header.svelte";
  import ReadingsShelf from "#lib/components/readings-shelf.svelte";
  import { Input } from "#lib/components/ui/input/index.ts";
  import WorkbookTabs from "#lib/components/workbook-tabs.svelte";
  import { useReferences } from "#lib/hooks/use-references.svelte.ts";

  const readings = useReferences();
  let filter = $state("");
  const shown = $derived.by(() => {
    const term = filter.trim().toLowerCase();
    return term
      ? readings.items.filter((reading) =>
          `${reading.title ?? ""} ${reading.author ?? ""} ${reading.origin ?? ""} ${reading.url ?? ""}`
            .toLowerCase()
            .includes(term),
        )
      : readings.items;
  });

  async function openExternal(url: string) {
    try {
      const reading = await readings.create(url);
      await goto(`/refs/${reading.file_path}`);
    } catch {
      return;
    }
  }
</script>

<svelte:head>
  <title>Readings | Great Minds</title>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden">
  <PageHeader />

  <div class="min-h-0 flex-1 overflow-y-auto">
    <main class="mx-auto max-w-[740px] px-4 pt-8 pb-20 md:px-10">
      <WorkbookTabs />
      {#snippet find()}
        {#if readings.items.length > 0}
          <div class="mb-6 flex w-full items-center gap-2">
            <Search size={14} class="shrink-0 text-muted-foreground" />
            <Input
              bind:value={filter}
              class="h-7 rounded-sm border-ink-border bg-transparent px-3 font-serif text-[length:var(--text-small)] text-foreground caret-gold placeholder:text-input focus-visible:border-gold-dim focus-visible:ring-0 dark:bg-transparent"
              placeholder="Find a reading…"
              aria-label="Find a reading"
            />
          </div>
        {/if}
      {/snippet}
      <ReadingsShelf
        items={shown}
        {find}
        filtered={filter.trim().length > 0}
        loading={readings.loading}
        error={readings.error}
        creating={readings.creating}
        createError={readings.createError}
        hasNextPage={readings.references.hasNextPage}
        fetchingNextPage={readings.references.isFetchingNextPage}
        onLoadMore={readings.references.fetchNextPage}
        onOpen={(reading) => void goto(`/refs/${reading.file_path}`)}
        onOpenExternal={openExternal}
      />
    </main>
  </div>
</div>
