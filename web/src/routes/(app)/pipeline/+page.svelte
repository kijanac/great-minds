<script lang="ts">
  import { page } from "$app/state";

  import PipelineContainer from "#lib/components/pipeline-container.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { vaultIdFrom } from "#lib/vault-selection.ts";

  const requested = $derived(page.url.searchParams.get("vault"));
  const routeVaultId = $derived(vaultIdFrom(requested));
</script>

{#if requested !== null && routeVaultId === null}
  <ErrorState message="This pipeline link has an invalid vault." />
{:else}
  {#key page.url.search}
    <PipelineContainer {routeVaultId} />
  {/key}
{/if}
