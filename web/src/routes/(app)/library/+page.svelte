<script lang="ts">
  import LibraryContainer from "#lib/components/library-container.svelte";
  import { activeVault } from "#lib/hooks/use-vault.svelte.ts";
</script>

<svelte:head>
  <title>Library | Great Minds</title>
</svelte:head>

{#key activeVault.id}
  <LibraryContainer vaultId={activeVault.id} />
{/key}
