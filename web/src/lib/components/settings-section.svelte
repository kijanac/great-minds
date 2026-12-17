<script lang="ts">
  import type { Snippet } from "svelte";

  let { title, action, children }: { title: string; action?: Snippet; children: Snippet } =
    $props();
</script>

<section>
  <div class="flex min-h-11 items-center justify-between gap-2">
    <h2
      class="font-serif text-[19px] leading-[1.4] tracking-[-0.025em] text-balance text-gold italic max-[361px]:text-base"
    >
      {title}
    </h2>
    {@render action?.()}
  </div>
  {@render children()}
</section>
