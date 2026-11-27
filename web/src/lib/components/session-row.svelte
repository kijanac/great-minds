<script lang="ts">
  import CornerUpRight from "@lucide/svelte/icons/corner-up-right";
  import type { Snippet } from "svelte";

  import { Button } from "#lib/components/ui/button/index.ts";
  import type { SessionSummary } from "#lib/types.ts";
  import { docDisplayName } from "#lib/utils.ts";

  let {
    session,
    place,
    action,
    onOpen,
  }: {
    session: SessionSummary;
    place?: string;
    action?: Snippet;
    onOpen: (id: string) => void;
  } = $props();

  function formatDate(date: Date): string {
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }
</script>

<div
  class="group flex items-center gap-2 rounded-sm focus-within:bg-ink-raised hover:bg-ink-raised"
>
  <Button
    variant="ghost"
    onclick={() => onOpen(session.id)}
    class="h-auto min-w-0 flex-1 flex-col items-start justify-start gap-1.5 rounded-sm px-3 py-3 text-left whitespace-normal hover:bg-transparent"
  >
    <span
      class="w-full font-serif text-[length:var(--text-body)] leading-relaxed text-warm-dim transition-colors [overflow-wrap:anywhere] group-hover:text-warm"
    >
      {session.query}
    </span>
    <span
      class="flex w-full min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 font-mono text-[length:var(--text-chrome)] text-muted-foreground"
    >
      {#if session.origin}
        <span
          class="inline-flex min-w-0 items-baseline gap-1 text-warm-ghost transition-colors [overflow-wrap:anywhere] group-hover:text-warm-faint"
        >
          <CornerUpRight size={10} class="shrink-0 text-gold-muted" />
          {session.origin.passage
            ? `“${session.origin.passage.quote.length > 60 ? `${session.origin.passage.quote.slice(0, 60)}…` : session.origin.passage.quote}” in`
            : "from"}
          {session.origin_title ??
            (session.origin.kind === "document"
              ? docDisplayName(session.origin.doc_path)
              : "a conversation")}
        </span>
      {/if}
      {#if place}
        <span class="min-w-0 text-warm-ghost [overflow-wrap:anywhere]">{place}</span>
      {/if}
      <span class="shrink-0">{formatDate(session.updated_at)}</span>
    </span>
  </Button>
  {@render action?.()}
</div>
