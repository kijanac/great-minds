<script lang="ts">
  import { page } from "$app/state";
  import { Uuid } from "@great-minds/domain";
  import { Option, Schema } from "effect";

  import PageHeader from "#lib/components/page-header.svelte";
  import VaultSettings from "#lib/components/vault-settings.svelte";

  const decodeVaultId = Schema.decodeOption(Uuid);
  const vaultId = $derived(
    page.params.id === undefined ? null : Option.getOrNull(decodeVaultId(page.params.id)),
  );
</script>

<svelte:head>
  <title>Vault settings | Great Minds</title>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden">
  <PageHeader title="settings" />

  <div class="min-h-0 flex-1 overflow-y-scroll">
    <main class="mx-auto max-w-[640px] px-5 pt-10 pb-24 md:px-10">
      {#if vaultId}
        {#key vaultId}
          <VaultSettings {vaultId} />
        {/key}
      {/if}
    </main>
  </div>
</div>
