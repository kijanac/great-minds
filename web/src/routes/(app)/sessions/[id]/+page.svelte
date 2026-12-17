<script lang="ts">
  import { page } from "$app/state";
  import { SessionId } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import HomeContainer from "#lib/components/home-container.svelte";
  import { ErrorState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { activeVault, switchVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import { vaultIdFrom } from "#lib/vault-selection.ts";

  const decodeSessionId = Schema.decodeOption(SessionId);
  const sessionId = $derived(
    page.params.id === undefined ? null : Option.getOrNull(decodeSessionId(page.params.id)),
  );
  const vaults = useVaults();
  const requested = $derived(page.url.searchParams.get("vault"));
  const vaultId = $derived(vaultIdFrom(requested));
  const member = $derived(vaults.data?.some((vault) => vault.id === vaultId) ?? false);

  $effect(() => {
    if (vaultId !== null && member) switchVault(vaultId);
  });
</script>

<svelte:head>
  <title>Conversation | Great Minds</title>
</svelte:head>

{#if requested !== null && vaultId === null}
  <ErrorState message="This conversation link has an invalid vault." />
{:else if !sessionId}
  <ErrorState message="This conversation link is invalid." />
{:else if vaults.error}
  <ErrorState message="Couldn’t load your vaults." onRetry={() => void vaults.refetch()} />
{:else if !vaultId && vaults.data?.length === 0}
  <ErrorState message="This conversation link needs a vault." />
{:else if !vaultId && !vaults.data?.some((vault) => vault.id === activeVault.id)}
  <Opening />
{:else}
  {#key `${vaultId}:${sessionId}`}
    <HomeContainer
      {sessionId}
      vaultId={vaultId ?? activeVault.id}
      readOnly={vaultId !== null && !member}
    />
  {/key}
{/if}
