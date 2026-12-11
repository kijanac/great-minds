<script lang="ts">
  import { page } from "$app/state";
  import { Uuid } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import PipelineContainer from "#lib/components/pipeline-container.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { activeVault } from "#lib/hooks/use-vault.svelte.ts";
  import { vaultIdFrom } from "#lib/vault-selection.ts";

  const requested = $derived(page.url.searchParams.get("vault"));
  const routeVaultId = $derived(vaultIdFrom(requested));

  const decodeJobId = Schema.decodeOption(Uuid);
  const routeJobId = $derived(
    page.params.jobId === undefined ? null : Option.getOrNull(decodeJobId(page.params.jobId)),
  );
</script>

{#if requested !== null && routeVaultId === null}
  <ErrorState message="This run link has an invalid vault." />
{:else if routeJobId && (routeVaultId || activeVault.id)}
  {#key `${routeJobId}:${requested}`}
    <PipelineContainer {routeJobId} {routeVaultId} />
  {/key}
{/if}
