<script lang="ts">
  import { snapshot } from "$app/navigation";
  import type { Uuid } from "@great-minds/domain";
  import { untrack } from "svelte";

  import IngestionFlow from "#lib/components/ingestion-flow.svelte";
  import LibraryContent from "#lib/components/library-content.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import { Opening } from "#lib/components/ui/feedback/index.ts";
  import { useLibrary } from "#lib/hooks/use-library.svelte.ts";

  let { vaultId }: { vaultId: Uuid } = $props();
  const vault = untrack(() => vaultId);
  const library = useLibrary(vault);
  const currentVault = $derived(library.vault);
  let scroller = $state<HTMLDivElement>();
  snapshot({
    capture: () => ({ vault, top: scroller?.scrollTop ?? 0 }),
    restore: (saved) => {
      if (saved.vault === vault && scroller) scroller.scrollTop = saved.top;
    },
  });

  let updatedSinceVisit = $state(false);
  let checked = false;
  $effect(() => {
    const updated = library.lastUpdated;
    if (!updated || checked) return;
    checked = true;
    const key = `library-seen:${vault}`;
    const seen = Number(localStorage.getItem(key) ?? "0");
    updatedSinceVisit = seen > 0 && updated.getTime() > seen;
    localStorage.setItem(key, String(updated.getTime()));
  });
</script>

{#if !currentVault || (!scroller && library.opening)}
  <Opening />
{:else}
  <div class="flex h-dvh flex-col overflow-hidden">
    <PageHeader />

    <div bind:this={scroller} class="min-h-0 flex-1 overflow-y-scroll">
      <LibraryContent {library} {updatedSinceVisit}>
        {#snippet feed()}
          {#if currentVault.role === "owner"}
            <div class="mt-[26px] flex flex-col items-center">
              <IngestionFlow
                pipelineHref={library.pipelineHref}
                vaultId={vault}
                vaultName={currentVault.name}
                locked={library.locked}
              />
            </div>
          {/if}
        {/snippet}
      </LibraryContent>
    </div>
  </div>
{/if}
