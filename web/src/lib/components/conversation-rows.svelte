<script lang="ts">
  import { sessionLabel } from "@great-minds/domain";
  import type { Snippet } from "svelte";

  import type { AccountConversation } from "#lib/api/sessions.ts";
  import Gathering from "#lib/components/gathering.svelte";
  import Reveal from "#lib/components/reveal.svelte";
  import { sessionOriginLabel } from "#lib/session-origin.ts";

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

  function when(date: Date) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (date >= today) return full ? "Today" : "today";
    const week = new Date(today);
    week.setDate(today.getDate() - 6);
    return date.toLocaleDateString(
      "en-US",
      date >= week
        ? { weekday: full ? "long" : "short" }
        : {
            month: full ? "long" : "short",
            day: "numeric",
            ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
          },
    );
  }
</script>

{#each items as conversation, index (conversation.id)}
  {@const where = place(conversation)}
  {@const origin = conversation.origin}
  {@const day =
    items[index - 1]?.updated_at.toDateString() !== conversation.updated_at.toDateString()}
  {@const busy = opening === conversation.id}
  {#if day}
    <Reveal open={full}>
      <h2
        class={`flex items-center gap-3.5 font-mono text-[10px] leading-[1.65] font-medium tracking-[.14em] text-gold-muted uppercase after:h-px after:flex-1 after:bg-warm-ghost/25 ${index === 0 ? "mt-5" : "mt-6 md:mt-7"}`}
      >
        {when(conversation.updated_at)}
      </h2>
    </Reveal>
  {/if}
  <Reveal open={full || index < recent}>
    <div class="group relative">
      <button
        type="button"
        onmousedown={(event) => event.preventDefault()}
        onpointerenter={onPrepare}
        onpointerdown={onPrepare}
        onfocus={onPrepare}
        aria-busy={busy}
        onclick={() => onOpen(conversation)}
        class={`group/row w-full border-t text-left transition-[padding,background-color,border-color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none motion-reduce:transition-none ${
          full
            ? `block pt-[15px] pb-4 ${day ? "border-transparent" : "border-ink-subtle"}`
            : "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3.5 border-transparent px-[18px] py-2.5 hover:bg-ink-raised focus-visible:bg-ink-raised"
        }`}
      >
        <span
          data-row-title={conversation.id}
          class={`min-w-0 font-serif group-aria-busy/row:text-gold group-focus-visible/row:text-gold transition-[font-size,color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            full
              ? `block text-[19px] leading-[1.38] tracking-[-.035em] text-balance [overflow-wrap:anywhere] group-hover:text-gold sm:text-[20px] ${where.lost ? "text-muted-foreground" : "text-warm"}`
              : "truncate text-[length:var(--text-small)] leading-[1.55] text-warm-dim italic group-hover:text-warm"
          }`}>{sessionLabel(conversation)}</span
        >
        {#if !full}
          <span
            class="font-mono text-[length:var(--text-chrome)] text-muted-foreground"
            class:invisible={busy}>{when(conversation.updated_at)}</span
          >
        {/if}
        {#if busy}
          <span
            class={`absolute grid place-items-center ${full ? "bottom-3 left-0" : "top-1/2 right-[18px] -translate-y-1/2"}`}
            role="status"
          >
            <Gathering motion="fold" class="size-[21px]" />
            <span class="sr-only">Opening conversation…</span>
          </span>
        {/if}
        <span class="col-span-2 block min-w-0">
          <Reveal open={full}>
            {#if conversation.answer_excerpt}
              <span
                class="mt-1 line-clamp-2 font-serif text-[13.5px] leading-[1.6] text-pretty text-warm-faint [overflow-wrap:anywhere] sm:text-[14px]"
                >{conversation.answer_excerpt}</span
              >
            {/if}
            <span
              class="mt-2 mr-8 line-clamp-2 font-mono text-[10.5px] leading-[1.6] text-balance text-warm-ghost [overflow-wrap:anywhere] sm:line-clamp-none sm:text-[11px]"
              class:invisible={busy}
            >
              <span class:italic={where.lost}>{where.label}</span>{#if origin}<span
                  aria-hidden="true"
                  class="mx-1">·</span
                ><span
                  class={`font-serif text-[12.5px] leading-[1.5] tracking-[-.012em] italic ${origin.passage ? "text-btw-bright" : "text-gold"}`}
                  ><em class="text-[14px] tracking-[-.025em] whitespace-nowrap"
                    >{origin.passage ? "btw · " : "on "}</em
                  >{sessionOriginLabel(origin, conversation.origin_title)}</span
                >
              {/if}
            </span>
          </Reveal>
        </span>
      </button>
      {#if full && action}
        <div class="absolute right-0 bottom-0">{@render action(conversation)}</div>
      {/if}
    </div>
    {@render failure?.(conversation)}
  </Reveal>
{/each}
