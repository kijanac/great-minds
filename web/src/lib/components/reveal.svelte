<script lang="ts">
  import type { Snippet } from "svelte";

  let { open, children }: { open: boolean; children: Snippet } = $props();
</script>

<div
  class={`grid transition-[grid-template-rows] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
    open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
  }`}
  inert={!open}
>
  <div class="min-h-0 overflow-hidden">{@render children()}</div>
</div>
