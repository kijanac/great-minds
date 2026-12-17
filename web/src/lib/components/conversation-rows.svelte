<script lang="ts">
  import { sessionLabel } from "@great-minds/domain";
  import type { Snippet } from "svelte";

  import type { AccountConversation } from "#lib/api/sessions.ts";
  import Gathering from "#lib/components/gathering.svelte";
  import Reveal from "#lib/components/reveal.svelte";
  import { docDisplayName } from "#lib/utils.ts";

  let {
    items,
    full,
    recent = 3,
    place,
    action,
    onOpen,
    failure,
    opening,
    onPrepare,
  }: {
    items: readonly AccountConversation[];
    full: boolean;
    recent?: number;
    place: (conversation: AccountConversation) => { label: string; lost: boolean };
    action?: Snippet<[AccountConversation]>;
    onOpen: (conversation: AccountConversation) => void;
    opening?: string | null;
    failure?: Snippet<[AccountConversation]>;
    onPrepare: () => void;
  } = $props();

  const DAY = 24 * 60 * 60 * 1000;
  const startOfToday = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();

  const group = (date: Date) => {
    const today = startOfToday();
    if (date.getTime() >= today) return "Today";
    if (date.getTime() >= today - 6 * DAY) return "This week";
    return "Earlier";
  };

  const when = (date: Date) => {
    const today = startOfToday();
    if (date.getTime() >= today) return "today";
    if (date.getTime() >= today - 6 * DAY)
      return date.toLocaleDateString("en-US", { weekday: "short" });
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
    });
  };

  const about = (conversation: AccountConversation) => {
    const origin = conversation.origin;
    if (origin === null) return null;
    return (
      conversation.origin_title ??
      (origin.kind === "document" ? docDisplayName(origin.doc_path) : "a conversation")
    );
  };

  const rows = $derived(
    items.map((conversation, index) => ({
      conversation,
      index,
      group: group(conversation.updated_at),
      heading:
        index === 0 || group(items[index - 1]!.updated_at) !== group(conversation.updated_at),
    })),
  );
</script>

{#each rows as { conversation, index, group: heading, heading: startsGroup } (conversation.id)}
  {@const where = place(conversation)}
  {@const topic = about(conversation)}
  {#if startsGroup}
    <Reveal open={full}>
      <p
        class="mt-[18px] pt-1 font-mono text-[10px] leading-[1.6] font-medium tracking-[0.14em] text-gold-muted uppercase"
      >
        {heading}
      </p>
    </Reveal>
  {/if}
  <Reveal open={full || index < recent}>
    <div class="group flex items-start gap-2">
      <button
        type="button"
        onmousedown={(event) => event.preventDefault()}
        onpointerenter={onPrepare}
        onpointerdown={onPrepare}
        onfocus={onPrepare}
        aria-busy={opening === conversation.id}
        onclick={() => onOpen(conversation)}
        class={`group/row grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3.5 border-t text-left transition-[padding,background-color,border-color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none motion-reduce:transition-none ${
          full
            ? "border-ink-subtle py-[13px]"
            : "border-transparent px-[18px] py-2.5 hover:bg-ink-raised focus-visible:bg-ink-raised"
        }`}
      >
        <span
          data-row-title={conversation.id}
          class={`min-w-0 font-serif leading-[1.55] group-aria-busy/row:text-gold group-focus-visible/row:text-gold transition-[font-size,color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            full
              ? `line-clamp-2 text-[length:var(--text-body)] [overflow-wrap:anywhere] group-hover:text-gold ${where.lost ? "text-muted-foreground" : "text-warm"}`
              : "truncate text-[length:var(--text-small)] text-warm-dim italic group-hover:text-warm"
          }`}>{sessionLabel(conversation)}</span
        >
        <span class="relative font-mono text-[length:var(--text-chrome)] text-muted-foreground">
          <span class:invisible={opening === conversation.id}>{when(conversation.updated_at)}</span>
          {#if opening === conversation.id}
            <span class="absolute inset-0 grid place-items-center" role="status">
              <Gathering motion="fold" class="size-[21px]" />
              <span class="sr-only">Opening conversation…</span>
            </span>
          {/if}
        </span>
        <span class="col-span-2">
          <Reveal open={full}>
            {#if conversation.answer_excerpt}
              <span
                class="mt-0.5 block truncate font-serif text-[length:var(--text-small)] leading-[1.6] text-warm-dim"
                >{conversation.answer_excerpt}</span
              >
            {/if}
            <span
              class="mt-1 flex flex-wrap gap-x-2.5 font-mono text-[length:var(--text-chrome)] leading-[1.7] tracking-[0.02em] text-muted-foreground"
            >
              <span class={where.lost ? "text-warm-ghost italic" : ""}>{where.label}</span>
              {#if topic}
                <span class="min-w-0 truncate text-gold-muted">on {topic}</span>
              {/if}
            </span>
          </Reveal>
        </span>
      </button>
      {#if full && action}
        <div class="pt-2.5">{@render action(conversation)}</div>
      {/if}
    </div>
    {@render failure?.(conversation)}
  </Reveal>
{/each}
