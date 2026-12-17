<script lang="ts">
  import ChartColumn from "@lucide/svelte/icons/chart-column";
  import LogOut from "@lucide/svelte/icons/log-out";
  import Moon from "@lucide/svelte/icons/moon";
  import Settings from "@lucide/svelte/icons/settings";
  import SlidersHorizontal from "@lucide/svelte/icons/sliders-horizontal";
  import Sun from "@lucide/svelte/icons/sun";

  import { goto } from "$app/navigation";
  import { auth } from "#lib/auth.svelte.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import { COMMAND_TRIGGER_CLASS } from "#lib/control-styles.ts";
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
    <DropdownMenu.Trigger aria-label="Account settings" class={COMMAND_TRIGGER_CLASS}>
      <Settings
        class="group-aria-expanded:rotate-30 motion-safe:transition-transform motion-safe:duration-[280ms] motion-safe:ease-[cubic-bezier(.22,1,.36,1)]"
      />
    </DropdownMenu.Trigger>
    <DropdownMenu.Content>
      <DropdownMenu.Item onSelect={() => void goto("/settings")}>
        <SlidersHorizontal />
        Settings
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => void goto("/usage")}>
        <ChartColumn />
        Usage
      </DropdownMenu.Item>
      <DropdownMenu.Item onSelect={() => theme.toggle()}>
        {#if theme.current === "dark"}
          <Sun />
          Light mode
        {:else}
          <Moon />
          Dark mode
        {/if}
      </DropdownMenu.Item>
      <DropdownMenu.Separator />
      <DropdownMenu.Item closeOnSelect={false} onSelect={() => void signOut()}>
        <LogOut />
        {signOutFailed ? "Couldn’t sign out, try again" : "Sign out"}
      </DropdownMenu.Item>
    </DropdownMenu.Content>
  </DropdownMenu.Root>
{/if}
