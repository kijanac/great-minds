<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  let {
    children,
    label,
    ref = $bindable<HTMLElement>(),
    onscroll,
  }: {
    children: Snippet;
    label: string;
    ref?: HTMLElement;
    onscroll?: HTMLAttributes<HTMLElement>["onscroll"];
  } = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex (The pane needs a focus target for native keyboard scrolling.) -->
<section
  bind:this={ref}
  data-reading-pane
  aria-label={label}
  tabindex="0"
  class="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable] focus-visible:-outline-offset-2"
  {onscroll}
>
  {@render children()}
</section>
