<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, action, children }: { title: string; action?: Snippet; children: Snippet } =
    $props();
</script>

<section>
  <div class="mb-2 flex min-h-8 items-center justify-between gap-4">
    <h2 class="font-serif text-[length:var(--text-heading)] text-warm">{title}</h2>
    {@render action?.()}
  </div>
  {@render children()}
</section>
