<script lang="ts">
  import ArticlePanel from "#lib/components/article-panel.svelte";
  import IngestionFlow from "#lib/components/ingestion-flow.svelte";
  import LibraryContent from "#lib/components/library-content.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import PanelHost from "#lib/components/panel-host.svelte";
  import { useLibrary } from "#lib/hooks/use-library.svelte.ts";
  import { usePanelCard } from "#lib/hooks/use-panel-card.svelte.ts";
  import { useActiveJobs } from "#lib/hooks/use-active-job.svelte.ts";
  import { useMe } from "#lib/hooks/use-me.svelte.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";

  const card = usePanelCard();
  const vaults = useVaults();
  const activeJobs = useActiveJobs();
  const me = useMe();
  const currentVault = $derived(vaults.data?.find((vault) => vault.id === activeVault.id) ?? null);
  const library = useLibrary(
    () => card.selectedCard,
    (sourceId) => {
      if (card.selectedCard?.document_id === sourceId) card.close();
    },
  );

  let updatedSinceVisit = $state(false);
  let checkedVault: string | null = null;
  $effect(() => {
    const vaultId = activeVault.id;
    const updated = library.lastUpdated;
    if (!vaultId || !updated || checkedVault === vaultId) return;
    checkedVault = vaultId;
    const key = `library-seen:${vaultId}`;
    const seen = Number(localStorage.getItem(key) ?? "0");
    updatedSinceVisit = seen > 0 && updated.getTime() > seen;
    localStorage.setItem(key, String(updated.getTime()));
  });

  const actions = {
    chooseType: library.chooseType,
    showAll: library.showAll,
    openArticle: card.openArticle,
    openSource: card.openSource,
    deleteSource: library.deleteSource,
    requestDeletion: library.requestDeletion,
  };
</script>

<svelte:head>
  <title>Library | Great Minds</title>
</svelte:head>

<PanelHost open={!!card.selectedCard} onClose={card.close}>
  {#snippet panel()}
    {#if card.selectedCard}
      <ArticlePanel
        card={card.selectedCard}
        content={library.panel.data ?? null}
        loading={library.panel.isLoading}
        context="citation"
        onClose={card.close}
        onFullScreen={card.maximize}
        focus={card.focus}
        passageHref={card.passageHref}
        onOpenPath={card.openPath}
        onLinkClick={card.onLinkClick}
      />
    {/if}
  {/snippet}

  <div class="flex h-dvh flex-col overflow-hidden">
    <PageHeader />

    <div class="min-h-0 flex-1 overflow-y-auto">
      <LibraryContent {library} {actions} {updatedSinceVisit} vaultName={currentVault?.name ?? ""}>
        {#snippet feed()}
          {#if currentVault && library.canUpdate}
            <div class="mt-[26px] flex flex-col items-center">
              {#key currentVault.id}
                <IngestionFlow
                  pipelineHref={activeJobs.href}
                  vaultId={currentVault.id}
                  vaultName={currentVault.name}
                  locked={!me.canUseModels}
                />
              {/key}
            </div>
          {/if}
        {/snippet}
      </LibraryContent>
    </div>
  </div>
</PanelHost>
