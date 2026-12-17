<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import type { ComponentProps } from "svelte";
  import { CHOICE_MENU_CLASS, COMMAND_MENU_CLASS } from "#lib/control-styles.ts";
  import { cn } from "#lib/utils.js";
  import type { WithoutChildrenOrChild } from "#lib/components/ui/types.js";
  import DropdownMenuPortal from "./dropdown-menu-portal.svelte";

  let {
    ref = $bindable(null),
    variant = "command",
    portalProps,
    class: className,
    ...restProps
  }: DropdownMenu.ContentProps & {
    variant?: "command" | "choice";
    portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DropdownMenuPortal>>;
  } = $props();
</script>

<DropdownMenuPortal {...portalProps}>
  <DropdownMenu.Content
    bind:ref
    data-slot="dropdown-menu-content"
    align="end"
    sideOffset={variant === "command" ? 2 : 4}
    alignOffset={variant === "command" ? 5 : 0}
    collisionPadding={8}
    class={cn(
      variant === "command" ? COMMAND_MENU_CLASS : CHOICE_MENU_CLASS,
      "max-h-(--bits-dropdown-menu-content-available-height) origin-(--bits-dropdown-menu-content-transform-origin) overflow-y-auto",
      className,
    )}
    {...restProps}
  />
</DropdownMenuPortal>
