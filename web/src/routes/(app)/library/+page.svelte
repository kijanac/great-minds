<script lang="ts">
  import LibraryContainer from "#lib/components/library-container.svelte";
  import { ErrorState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";

  const vaults = useVaults();
</script>

<svelte:head>
  <title>Library | Great Minds</title>
</svelte:head>

{#if vaults.error}
  <ErrorState message="Couldn’t load your vaults." onRetry={() => void vaults.refetch()} />
{:else if vaults.data?.length === 0}
  <ErrorState message="You don’t have a vault yet." />
{:else if !activeVault.id || (vaults.data && !vaults.data.some((v) => v.id === activeVault.id))}
  <Opening />
{:else}
  {#key activeVault.id}
    <LibraryContainer vaultId={activeVault.id} />
  {/key}
{/if}
