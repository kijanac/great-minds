<script lang="ts">
  import Search from "@lucide/svelte/icons/search";

  import ArticlePanel from "#lib/components/article-panel.svelte";
  import IngestionFlow from "#lib/components/ingestion-flow.svelte";
  import LibraryContent from "#lib/components/library-content.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import PanelHost from "#lib/components/panel-host.svelte";
  import { Input } from "#lib/components/ui/input/index.ts";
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
    {#snippet search()}
      <div class="flex w-full max-w-[300px] items-center gap-2">
        <Search size={14} class="shrink-0 text-muted-foreground" />
        <Input
          value={library.search}
          oninput={(event) => library.setSearch(event.currentTarget.value)}
          class="h-7 rounded-sm border-ink-border bg-transparent px-3 font-serif text-[length:var(--text-small)] text-foreground caret-gold placeholder:text-input focus-visible:border-gold-dim focus-visible:ring-0 dark:bg-transparent"
          placeholder="Search library..."
        />
      </div>
    {/snippet}
    <PageHeader trailing={search} />

    <div class="min-h-0 flex-1 overflow-y-auto">
      <LibraryContent {library} {actions} {updatedSinceVisit} vaultName={currentVault?.name ?? ""}>
        {#snippet feed()}
          {#if currentVault && library.canUpdate}
            <div class="mb-10 flex flex-col items-center">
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
