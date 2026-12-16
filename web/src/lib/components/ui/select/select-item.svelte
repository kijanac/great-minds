<script lang="ts">
  import { Select } from "bits-ui";
  import Check from "@lucide/svelte/icons/check";
  import { MENU_ITEM_CLASS } from "#lib/control-styles.ts";
  import { cn, type WithoutChildrenOrChild } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    class: className,
    value,
    label = value,
    ...restProps
  }: WithoutChildrenOrChild<Select.ItemProps> = $props();
</script>

<Select.Item
  bind:ref
  {value}
  {label}
  data-slot="select-item"
  class={cn(MENU_ITEM_CLASS, "aria-selected:text-gold", className)}
  {...restProps}
>
  {#snippet children({ selected })}
    <span class="min-w-0 flex-1">{label}</span>
    {#if selected}<Check />{/if}
  {/snippet}
</Select.Item>
