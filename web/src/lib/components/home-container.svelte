<script lang="ts">
  import { afterNavigate, goto } from "$app/navigation";
  import type { SessionId, SessionOrigin, Uuid } from "@great-minds/domain";
  import { untrack } from "svelte";

  import HomeContent from "#lib/components/home-content.svelte";
  import { ErrorState, LoadingState } from "#lib/components/ui/feedback/index.ts";
  import { useSavedSession } from "#lib/hooks/use-saved-session.svelte.ts";
  import { useVaults } from "#lib/hooks/use-vault.svelte.ts";

  let {
    sessionId,
    vaultId = null,
    readOnly = false,
    initialQuery,
    origin,
  }: {
    sessionId?: SessionId;
    vaultId?: Uuid | null;
    readOnly?: boolean;
    initialQuery?: string;
    origin?: SessionOrigin;
  } = $props();

  const vaults = useVaults();
  const openedVault = untrack(() => vaultId);
  const saved = useSavedSession(
    () => sessionId ?? null,
    () => openedVault,
  );
  let visit = $state(0);
  let mounted = false;

  afterNavigate(({ shallow, type }) => {
    if (shallow && type === "goto") return;
    if (mounted) visit += 1;
    mounted = true;
  });

  $effect(() => {
    if (vaults.isSuccess && !sessionId && vaults.data.length === 0) {
      void goto("/vaults/new", { replace: true });
    }
  });
</script>

{#if vaults.error}
  <ErrorState message="Couldn't load your vaults." onRetry={() => void vaults.refetch()} />
{:else if vaults.isPending}
  <LoadingState label="Loading…" />
{:else if sessionId && saved.error}
  <ErrorState message="Couldn't load this conversation." onRetry={() => void saved.refetch()} />
{:else if sessionId && saved.isLoading}
  <LoadingState label="Loading conversation…" />
{:else}
  {#key `${sessionId ?? "new"}:${visit}`}
    <HomeContent
      saved={saved.data}
      vaultId={sessionId ? openedVault : vaultId}
      {readOnly}
      {initialQuery}
      {origin}
    />
  {/key}
{/if}
