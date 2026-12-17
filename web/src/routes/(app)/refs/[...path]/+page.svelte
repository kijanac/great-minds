<script lang="ts">
  import { page } from "$app/state";

  import ArticleReader from "#lib/components/article-reader.svelte";
  import { ErrorState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";

  const vaults = useVaults();
  const path = $derived(page.params.path);
  const vaultId = $derived(vaults.data?.find((v) => v.id === activeVault.id)?.id ?? null);
</script>

<svelte:head>
  <title>Reference | Great Minds</title>
</svelte:head>

{#if !path}
  <ErrorState message="This reading link is invalid." />
{:else if vaults.error}
  <ErrorState message="Couldn’t load your vaults." onRetry={() => void vaults.refetch()} />
{:else if vaults.isPending || (vaults.data.length > 0 && !vaultId)}
  <Opening />
{:else}
  {#key path}
    <ArticleReader {path} {vaultId} scope="personal" />
  {/key}
{/if}
