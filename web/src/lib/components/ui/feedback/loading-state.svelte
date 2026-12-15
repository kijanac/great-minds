<script lang="ts">
  import Gathering from "#lib/components/gathering.svelte";

  let { label = "Loading…" }: { label?: string } = $props();
</script>

<div role="status" class="flex h-full w-full flex-col items-center justify-center gap-4 py-10">
  <Gathering motion="fold" class="size-8" />
  <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
    {label}
  </p>
</div>
