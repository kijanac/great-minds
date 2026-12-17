<script lang="ts">
  import Gathering from "#lib/components/gathering.svelte";

  let { label = "Loading…", inline = false }: { label?: string; inline?: boolean } = $props();
</script>

<div
  role="status"
  class="opening flex w-full flex-col items-center justify-center gap-4 py-10"
  class:h-full={!inline}
>
  <Gathering motion="fold" class="size-8" />
  <p
    class:sr-only={inline}
    class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost"
  >
    {label}
  </p>
</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .opening {
      animation: ink 160ms ease-out 120ms backwards;
    }
    @keyframes ink {
      from {
        opacity: 0;
      }
    }
  }
</style>
