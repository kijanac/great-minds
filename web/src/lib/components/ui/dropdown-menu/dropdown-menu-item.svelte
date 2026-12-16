<script lang="ts">
  import { DropdownMenu } from "bits-ui";
  import { MENU_ITEM_CLASS } from "#lib/control-styles.ts";
  import { cn } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    class: className,
    variant = "default",
    ...restProps
  }: DropdownMenu.ItemProps & {
    variant?: "default" | "destructive";
  } = $props();
</script>

<DropdownMenu.Item
  bind:ref
  data-slot="dropdown-menu-item"
  data-variant={variant}
  class={cn(
    MENU_ITEM_CLASS,
    variant === "destructive" &&
      "text-destructive data-highlighted:bg-destructive/10 data-highlighted:text-destructive",
    className,
  )}
  {...restProps}
/>
