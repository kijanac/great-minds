<script lang="ts">
  import { page } from "$app/state";

  import ArticleReader from "#lib/components/article-reader.svelte";
  import { ErrorState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { useLinkedVault } from "#lib/hooks/use-linked-vault.svelte.ts";

  const path = $derived(page.params.path);
  const linkedVault = useLinkedVault(() => page.url.searchParams.get("vault"));
</script>

<svelte:head>
  <title>Document | Great Minds</title>
</svelte:head>

{#if linkedVault.error}
  <ErrorState message={linkedVault.error} onRetry={linkedVault.retry} />
{:else if linkedVault.pending}
  <Opening />
{:else if path && linkedVault.id}
  {#key `${linkedVault.id}:${path}`}
    <ArticleReader {path} scope="vault" vaultId={linkedVault.id} />
  {/key}
{:else}
  <ErrorState message="This document link is invalid." />
{/if}
