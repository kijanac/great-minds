<script lang="ts">
  import type { ComponentProps, Snippet } from "svelte";
  import MarkdownView from "#lib/components/markdown-view.svelte";
  import ReplyInterrupted from "#lib/components/reply-interrupted.svelte";
  import ResearchTrace from "#lib/components/research-trace.svelte";
  import type { Exchange, SourceRef } from "#lib/types.ts";

  let {
    exchange,
    id,
    level = 2,
    opening = false,
    compact,
    streaming = false,
    onOpen,
    onRetry,
    body,
    children,
  }: {
    exchange: Pick<Exchange, "query" | "answer" | "sources" | "status" | "startedAt"> & {
      excerpt?: string;
    };
    id?: string;
    level?: 1 | 2;
    opening?: boolean;
    compact?: Pick<ComponentProps<typeof MarkdownView>, "onLinkClick" | "headingIds"> | undefined;
    streaming?: boolean;
    onOpen?: (source: SourceRef) => void;
    onRetry?: () => void;
    body?: Snippet<[text: string]>;
    children?: Snippet;
  } = $props();

  const text = $derived(exchange.answer);
</script>

<section {id} class={compact ? "mt-4 scroll-mt-6" : "scroll-mt-6"}>
  {#if compact}
    <p
      class="mb-4 whitespace-pre-wrap text-[length:var(--text-small)] leading-[1.72] text-warm-dim italic [overflow-wrap:anywhere]"
    >
      <span
        class="mr-1 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-warm-faint not-italic"
        >you</span
      >
      {exchange.query}
    </p>
  {:else}
    <svelte:element
      this={`h${level}`}
      data-morph={level === 1 ? "conv-title" : undefined}
      class={level === 1
        ? "mb-3 font-serif text-2xl leading-[1.3] tracking-tight text-warm whitespace-pre-wrap sm:text-title [overflow-wrap:anywhere]"
        : `${opening ? "" : "mt-14 border-t border-ink-subtle pt-7"} mb-2.5 font-serif text-[19px] leading-[1.4] tracking-[-.016em] text-pretty text-warm italic whitespace-pre-wrap [overflow-wrap:anywhere] max-[360px]:text-lg max-[360px]:leading-[1.4] md:mb-3 md:text-[length:var(--text-heading)]`}
    >
      {level === 1
        ? exchange.query.slice(0, 1).toUpperCase() + exchange.query.slice(1)
        : exchange.query}
    </svelte:element>
  {/if}
  <ResearchTrace {exchange} compact={compact !== undefined} {onOpen} />
  {#if exchange.excerpt}<MarkdownView source={exchange.excerpt} variant="answer" />{/if}
  {#if text}
    {#if compact}
      <div class="mb-3 text-[length:var(--text-small)] leading-[1.85] text-warm-dim">
        <MarkdownView {...compact} source={text} variant="btw" />
        {#if streaming}<span
            class="ml-px inline-block h-2.5 w-px animate-[blink_1s_step-end_infinite] bg-gold-muted align-middle"
          ></span>{/if}
      </div>
    {:else}
      <div data-answer>{@render body?.(text)}</div>
    {/if}
  {:else if compact && exchange.status === "running" && !streaming}
    <div
      class="mb-[9px] animate-[pulse-fade_1.6s_ease-in-out_infinite] text-[length:var(--text-small)] leading-[1.72] text-warm-faint"
    >
      saving response…
    </div>
  {/if}
  {#if exchange.status === "stopped" || exchange.status === "failed"}
    <ReplyInterrupted
      partial={exchange.answer.length > 0}
      stopped={exchange.status === "stopped"}
      {onRetry}
    />
  {:else if exchange.status === "completed" && !exchange.answer}
    <p class="text-[length:var(--text-small)] text-warm-faint">
      The response completed without an answer.
    </p>
  {/if}
  {@render children?.()}
</section>
