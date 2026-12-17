<script lang="ts">
  import { Select } from "bits-ui";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { cn, type WithoutChild } from "#lib/utils.js";

  let {
    ref = $bindable(null),
    class: className,
    children,
    ...restProps
  }: WithoutChild<Select.TriggerProps> = $props();
</script>

<Select.Trigger
  bind:ref
  data-slot="select-trigger"
  class={cn(
    "flex min-h-11 w-[12.375rem] max-w-full cursor-pointer items-center justify-between gap-2 rounded-[3px] border border-menu-rule px-2.5 py-2 text-left font-serif text-[length:var(--text-small)] text-warm outline-gold select-none hover:border-gold-muted focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50 aria-expanded:border-gold-muted motion-safe:transition-colors",
    className,
  )}
  {...restProps}
>
  <span class="min-w-0 wrap-anywhere">{@render children?.()}</span>
  <ChevronDown class="size-4 shrink-0 text-warm-ghost" />
</Select.Trigger>
