<script lang="ts">
  import { page } from "$app/state";
  import { Uuid } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import ArticleReader from "#lib/components/article-reader.svelte";
  import { ErrorState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { useLinkedVault } from "#lib/hooks/use-linked-vault.svelte.ts";

  const linkedVault = useLinkedVault(() => page.url.searchParams.get("vault"));

  const decodeSourceId = Schema.decodeOption(Uuid);
  const sourceId = $derived(
    page.params.id === undefined ? null : Option.getOrNull(decodeSourceId(page.params.id)),
  );
</script>

<svelte:head>
  <title>Source | Great Minds</title>
</svelte:head>

{#if linkedVault.error}
  <ErrorState message={linkedVault.error} onRetry={linkedVault.retry} />
{:else if linkedVault.pending}
  <Opening />
{:else if sourceId && linkedVault.id}
  {#key `${linkedVault.id}:${sourceId}`}
    <ArticleReader {sourceId} scope="vault" vaultId={linkedVault.id} />
  {/key}
{:else}
  <ErrorState message="This source link is invalid." />
{/if}
