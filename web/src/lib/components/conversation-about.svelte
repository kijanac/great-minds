<script lang="ts">
  import { snapshot } from "$app/navigation";
  import type { SessionOrigin } from "@great-minds/domain";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";

  import { uniqueQuoteSpan } from "#lib/anchor.ts";
  import Reveal from "#lib/components/reveal.svelte";
  import { sessionOriginLabel } from "#lib/session-origin.ts";

  let {
    origin,
    title,
    href,
  }: {
    origin: SessionOrigin;
    title: string | null;
    href: string | null;
  } = $props();

  const id = $props.id();
  const name = $derived(sessionOriginLabel(origin, title));
  const passage = $derived(origin.passage);
  const span = $derived(passage && uniqueQuoteSpan(passage.context, passage.quote));
  let open = $state(false);
  snapshot({ id: "source-passage", capture: () => open, restore: (value) => (open = value) });
</script>

<nav
  aria-label="What this conversation is about"
  class="mb-[18px] font-serif [overflow-wrap:anywhere] md:mb-[22px]"
>
  {#if passage}
    <div
      class={[
        "relative before:absolute before:top-3 before:-left-[11px] before:w-px before:bg-btw/60 md:before:-left-4",
        open ? "before:bottom-[5px]" : "before:bottom-3",
      ]}
    >
      <div class="relative flex min-h-11 items-center">
        <div
          class="pointer-events-none relative z-1 min-w-0 flex-1 py-[9px] text-[13px] leading-[1.52] tracking-[-.016em] text-balance text-gold italic md:py-2.5 md:text-sm md:leading-[1.52] md:tracking-[-.023em]"
        >
          <em
            class="mr-2 inline-block text-lg leading-none tracking-[-.045em] whitespace-nowrap text-btw-bright md:mr-3 md:text-xl md:leading-none"
            aria-hidden="true">btw</em
          >{#if href}<a
              {href}
              title="Return to passage"
              class="pointer-events-auto py-2 underline decoration-gold/30 underline-offset-[.25em] hover:text-gold-hover hover:decoration-current focus-visible:decoration-current"
              >{name}</a
            >{:else}{name}{/if}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={open ? "Hide BTW passage" : "Show BTW passage"}
          class="-mr-3 -ml-2 flex min-h-11 w-11 shrink-0 cursor-pointer justify-center self-stretch pt-3.5 pl-1 text-warm-ghost before:absolute before:inset-0 hover:text-gold md:pt-[15px]"
          onclick={() => (open = !open)}
        >
          <ChevronDown
            size={16}
            class={[
              "transition-transform duration-200 motion-reduce:transition-none",
              open && "rotate-180",
            ]}
          />
        </button>
      </div>
      <div {id}>
        <Reveal {open}>
          <blockquote
            class="pt-[3px] pb-0.5 text-[15px] leading-[1.7] text-pretty whitespace-pre-wrap text-warm-dim md:text-base md:leading-[1.72]"
          >
            {#if span}{passage.context.slice(0, span.start)}<mark
                class="border-b border-btw bg-btw/15 text-warm">{passage.quote}</mark
              >{passage.context.slice(span.end)}{:else}<q>{passage.quote}</q>{#if passage.context}<p
                  class="mt-2"
                >
                  {passage.context}
                </p>{/if}{/if}
          </blockquote>
        </Reveal>
      </div>
    </div>
  {:else}
    <div
      class="flex items-baseline gap-2 font-mono text-[length:var(--text-chrome)] text-warm-faint"
    >
      <span>about</span>
      {#if href}
        <a
          {href}
          class="line-clamp-2 text-gold-muted underline decoration-ink-border underline-offset-[3px] hover:text-gold"
          >{name}</a
        >
      {:else}
        <span class="line-clamp-2">{name}</span>
      {/if}
      <span class="shrink-0">› the whole document</span>
    </div>
  {/if}
</nav>
