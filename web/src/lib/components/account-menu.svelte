<script lang="ts">
  import LogOut from "@lucide/svelte/icons/log-out";
  import Moon from "@lucide/svelte/icons/moon";
  import Settings from "@lucide/svelte/icons/settings";
  import SlidersHorizontal from "@lucide/svelte/icons/sliders-horizontal";
  import Sun from "@lucide/svelte/icons/sun";

  import { goto } from "$app/navigation";
  import { auth } from "#lib/auth.svelte.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import { MENU_ITEM_CLASS, POPOVER_SURFACE_CLASS } from "#lib/control-styles.ts";
  import { theme } from "#lib/theme.svelte.ts";

  let signOutFailed = $state(false);

  async function signOut() {
    signOutFailed = false;
    try {
      await auth.logout();
    } catch {
      signOutFailed = true;
    }
  }
</script>

{#if auth.isAuthenticated}
  <DropdownMenu.Root>
    <DropdownMenu.Trigger>
      {#snippet child({ props })}
        <Button
          {...props}
          variant="ghost"
          size="icon-sm"
          aria-label="menu"
          class="shrink-0 rounded-sm text-warm-ghost hover:bg-ink-raised hover:text-gold"
        >
          <Settings class="size-4" />
        </Button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Content
      side="bottom"
      align="end"
      sideOffset={8}
      class={`w-auto min-w-0 p-1 ${POPOVER_SURFACE_CLASS}`}
    >
      <DropdownMenu.Item
        onclick={() => theme.toggle()}
        class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
      >
        {#if theme.current === "dark"}
          <Sun class="size-3.5" />
          light mode
        {:else}
          <Moon class="size-3.5" />
          dark mode
        {/if}
      </DropdownMenu.Item>
      <DropdownMenu.Item
        onclick={() => void goto("/settings")}
        class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
      >
        <SlidersHorizontal class="size-3.5" />
        settings
      </DropdownMenu.Item>
      <DropdownMenu.Item
        closeOnSelect={false}
        onclick={() => void signOut()}
        class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
      >
        <LogOut class="size-3.5" />
        {signOutFailed ? "couldn’t sign out, try again" : "sign out"}
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
