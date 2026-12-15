<script lang="ts">
  let {
    author,
    published,
    genre,
  }: { author: string | null; published: string | null; genre?: string | null } = $props();
  const details = $derived([published, genre].filter(Boolean).join(" · "));
</script>

{#if author || details}
  <p class="mb-3 font-mono text-chrome tracking-[0.06em] text-warm-faint [overflow-wrap:anywhere]">
    {#if author}
      <span class="font-serif text-body leading-[1.6] tracking-[-0.01em] text-warm italic"
        >{author}</span
      >{details ? " · " : ""}
    {/if}
    {details}
  </p>
{/if}
