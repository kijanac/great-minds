<script lang="ts">
  import { goto } from "$app/navigation";
  import ArrowLeftRight from "@lucide/svelte/icons/arrow-left-right";
  import Plus from "@lucide/svelte/icons/plus";

  import { activeVault, switchVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";

  let { label = "change" }: { label?: string } = $props();

  const vaults = useVaults();
  const list = $derived(vaults.data ?? []);

  function next() {
    const index = list.findIndex((vault) => vault.id === activeVault.id);
    const following = list[(index + 1) % list.length];
    if (following) switchVault(following.id);
  }
</script>

{#if vaults.isSuccess}
  {#if list.length === 0}
    <button
      type="button"
      onclick={() => void goto("/vaults/new")}
      class="inline-flex min-h-8 items-center gap-1.5 font-mono text-[length:var(--text-chrome)] text-muted-foreground hover:text-gold"
    >
      <Plus class="size-3" />new vault
    </button>
  {:else if list.length > 1}
    <button
      type="button"
      onclick={next}
      class="inline-flex min-h-8 items-center gap-1.5 font-mono text-[length:var(--text-chrome)] text-muted-foreground hover:text-gold"
    >
      <ArrowLeftRight class="size-3" />{label}
    </button>
  {/if}
{/if}
