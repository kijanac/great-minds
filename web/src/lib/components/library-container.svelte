<script lang="ts">
  import { goto, snapshot } from "$app/navigation";
  import type { Uuid } from "@great-minds/domain";
  import { untrack } from "svelte";

  import IngestionFlow from "#lib/components/ingestion-flow.svelte";
  import LibraryContent from "#lib/components/library-content.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import { Opening } from "#lib/components/ui/feedback/index.ts";
  import { useArticleLinksForReader } from "#lib/hooks/use-document.svelte.ts";
  import { useLibrary } from "#lib/hooks/use-library.svelte.ts";
  import { useActiveJobs } from "#lib/hooks/use-active-job.svelte.ts";
  import { useMe } from "#lib/hooks/use-me.svelte.ts";
  import { useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import type { SourceDocumentSummary } from "#lib/types.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let { vaultId }: { vaultId: Uuid } = $props();
  const vault = untrack(() => vaultId);
  const vaults = useVaults();
  const activeJobs = useActiveJobs(() => vault);
  const me = useMe();
  const currentVault = $derived(vaults.data?.find((entry) => entry.id === vault) ?? null);
  const library = useLibrary(vault);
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

  const actions = {
    chooseType: library.chooseType,
    showAll: library.showAll,
    articleLink: useArticleLinksForReader(vault, null).link,
    openSource: (source: SourceDocumentSummary) =>
      void goto(vaultHref(`/source/${source.id}`, vault)),
    deleteSource: library.deleteSource,
    requestDeletion: library.requestDeletion,
  };
</script>

{#if !currentVault || (library.showContents && library.contents.isPending && !scroller)}
  <Opening />
{:else}
  <div class="flex h-dvh flex-col overflow-hidden">
    <PageHeader />

    <div bind:this={scroller} class="min-h-0 flex-1 overflow-y-auto">
      <LibraryContent {library} {actions} {updatedSinceVisit} vaultName={currentVault.name}>
        {#snippet feed()}
          {#if library.canUpdate}
            <div class="mt-[26px] flex flex-col items-center">
              <IngestionFlow
                pipelineHref={activeJobs.href}
                vaultId={currentVault.id}
                vaultName={currentVault.name}
                locked={!me.canUseModels}
              />
            </div>
          {/if}
        {/snippet}
      </LibraryContent>
    </div>
  </div>
{/if}
