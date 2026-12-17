<script lang="ts">
  import ArrowUp from "@lucide/svelte/icons/arrow-up";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import CornerUpRight from "@lucide/svelte/icons/corner-up-right";
  import Square from "@lucide/svelte/icons/square";
  import { tick } from "svelte";

  import AnswerBlock from "#lib/components/answer-block.svelte";
  import ReplySubmissionError from "#lib/components/reply-submission-error.svelte";
  import SessionTurn from "#lib/components/session-turn.svelte";
  import ThreadSurface from "#lib/components/thread-surface.svelte";
  import * as Collapsible from "#lib/components/ui/collapsible/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { Conversation } from "#lib/conversation.svelte.ts";
  import { useSourceOpener } from "#lib/source-opener.ts";
  import type { ThreadLike } from "#lib/types.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let {
    btw,
    sourceTitle,
    onDismiss,
    readOnly = false,
    open = true,
    onOpenChange,
    hideWhenClosed = false,
  }: {
    btw: ThreadLike;
    sourceTitle?: (path: string) => string | null;
    onDismiss?: (btwId: string) => void;
    readOnly?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    hideWhenClosed?: boolean;
  } = $props();

  const live = $derived(btw instanceof Conversation && !readOnly ? btw : null);
  const opener = useSourceOpener();
  let input = $state("");
  let inputElement: HTMLTextAreaElement | null = $state(null);
  const isStreaming = $derived(live !== null && live.phase !== "idle" && live.phase !== "done");
  const stopLabel = $derived(
    live?.phase === "finalizing"
      ? "Saving response"
      : live?.stopStatus === "requested"
        ? "Stopping response"
        : "Stop generating",
  );
  let focusedDraft = false;
  let wasStreaming = false;

  $effect(() => {
    const element = inputElement;
    const streaming = isStreaming;
    const newDraft = !focusedDraft && btw.exchanges.length === 0;
    const finished = wasStreaming && !streaming;
    wasStreaming = streaming;
    if (element && open && live && !streaming && (newDraft || finished)) {
      if (newDraft) focusedDraft = true;
      void tick().then(() => {
        if (!element.isConnected || element.disabled) return;
        if (!newDraft) {
          const active = document.activeElement;
          if (active && active !== document.body) return;
          const pane = element.closest("[data-reading-pane]")?.getBoundingClientRect();
          const field = element.getBoundingClientRect();
          if (field.top < (pane?.top ?? 0) || field.bottom > (pane?.bottom ?? innerHeight)) return;
        }
        element.focus({ preventScroll: true });
        if (newDraft) element.scrollIntoView({ block: "nearest" });
      });
    }
  });

  async function submit() {
    const text = input.trim();
    if (!text || !live?.canAsk) return;
    if ((await live.ask(text, true)) && input.trim() === text) input = "";
  }
</script>

{#if !hideWhenClosed || open}
  <Collapsible.Root
    id={btw.sessionId ? `thread-${btw.sessionId}` : undefined}
    data-btw-id={btw.id}
    {open}
    {onOpenChange}
    class="my-3"
  >
    <ThreadSurface>
      <Collapsible.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="flex h-auto w-full items-baseline justify-start gap-2 rounded-none p-0 text-left hover:bg-transparent"
          >
            <span
              class="shrink-0 font-mono text-[length:var(--text-chrome)] tracking-[0.16em] text-btw uppercase"
            >
              btw
            </span>
            <span class="min-w-0 truncate text-[length:var(--text-caption)] text-warm-faint italic">
              “{btw.passage?.quote}”
            </span>
            <span class="shrink-0 text-gold-muted">
              {#if open}
                <ChevronDown size={12} />
              {:else}
                <ChevronRight size={12} />
              {/if}
            </span>
          </button>
        {/snippet}
      </Collapsible.Trigger>

      <Collapsible.Content>
        {#each btw.exchanges as exchange (exchange.id)}
          {@const streaming = exchange.status === "running" && live?.phase !== "finalizing"}
          <SessionTurn
            {exchange}
            onOpen={opener && live ? (source) => opener.openSource(exchange, source) : undefined}
            onRetry={live?.retryTarget?.exchange.id === exchange.id
              ? () => live.retry(exchange.id)
              : undefined}
            {streaming}
            compact
          >
            {#snippet body(text)}
              <AnswerBlock
                {text}
                {streaming}
                variant="btw"
                marginFootnotes={false}
                citations={exchange.citations}
                citationVault={live?.vaultId ?? null}
                sourceTitle={(path) =>
                  sourceTitle?.(path) ??
                  exchange.sources.find((s) => s.label === path)?.title ??
                  null}
                onLinkClick={opener?.followLink}
                onCitation={opener && live
                  ? (citation) => opener.openCitation(exchange, citation.href)
                  : undefined}
              />
            {/snippet}
          </SessionTurn>
        {/each}

        {#if live?.unavailable}
          <p role="status" class="mt-3 text-[length:var(--text-small)] text-warm-faint">
            {live.unavailable}
            <a
              class="text-gold underline underline-offset-4"
              href={vaultHref(`/sessions/${live.sessionId}`, live.vaultId)}
              >Try loading this note again</a
            >
          </p>
        {:else if live?.connectionError}
          <p role="status" class="mt-3 text-[length:var(--text-small)] text-warm-faint">
            {live.connectionError}
          </p>
          <Button
            variant="link"
            class="h-auto p-0 font-mono text-[length:var(--text-chrome)] text-gold"
            onclick={live.reconnect}>Reconnect</Button
          >
        {:else if live?.phase === "finalizing"}
          <p role="status" class="mt-3 font-mono text-[length:var(--text-chrome)] text-warm-faint">
            Saving response…
          </p>
        {/if}
        {#if live && !live.unavailable}
          <form
            class="mt-3"
            onsubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div class="flex items-end gap-3">
              <textarea
                bind:this={inputElement}
                bind:value={input}
                rows={2}
                aria-label={btw.exchanges.length === 0 ? "Ask a BTW" : "Reply to BTW"}
                disabled={isStreaming}
                class="max-h-52 min-h-12 w-full min-w-0 flex-1 resize-y border-0 border-b border-b-gold-dim bg-transparent py-1 font-serif text-[length:var(--text-body)] leading-[1.7] text-warm-dim italic caret-gold md:pointer-fine:text-[length:var(--text-small)] outline-none transition-colors placeholder:text-warm-faint focus:border-b-gold disabled:opacity-50"
                placeholder={btw.exchanges.length === 0 ? "Ask about this passage…" : "Reply…"}
                oninput={live.clearSubmissionFailure}
                onblur={(event) => {
                  if (
                    event.relatedTarget instanceof Node &&
                    event.currentTarget.form?.contains(event.relatedTarget)
                  )
                    return;
                  if (btw.draft && btw.exchanges.length === 0 && !input.trim() && onDismiss) {
                    onDismiss(btw.id);
                  }
                }}
                onkeydown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
                    event.preventDefault();
                    void submit();
                  }
                }}></textarea>
              {#if isStreaming}
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={stopLabel}
                  title={stopLabel}
                  disabled={!live.canStop}
                  onclick={live.stop}
                  class="shrink-0 border-gold-dim text-gold hover:bg-transparent hover:text-warm"
                >
                  <Square size={12} fill="currentColor" />
                </Button>
              {:else}
                <Button
                  type="submit"
                  variant="outline"
                  size="icon"
                  aria-label="Send BTW"
                  disabled={!input.trim()}
                  class="shrink-0 border-gold-dim text-gold hover:bg-transparent hover:text-warm"
                >
                  <ArrowUp size={15} />
                </Button>
              {/if}
            </div>
            {#if live.submissionFailed}
              <ReplySubmissionError class="mt-2" onRetry={() => void submit()} />
            {/if}
            {#if live.stopStatus === "failed"}
              <p
                role="alert"
                class="mt-2 font-mono text-[length:var(--text-chrome)] text-destructive"
              >
                Couldn’t stop the response. Try again.
              </p>
            {/if}
            {#if live.sessionId && btw.exchanges.length > 0}
              <div class="mt-3 flex justify-start sm:justify-end">
                <a
                  href={vaultHref(`/sessions/${live.sessionId}`, live.vaultId)}
                  class="flex shrink-0 items-center gap-1 font-mono text-[length:var(--text-chrome)] text-gold transition-colors hover:text-foreground"
                >
                  Open full page
                  <CornerUpRight size={11} />
                </a>
              </div>
            {/if}
          </form>
        {/if}
      </Collapsible.Content>
    </ThreadSurface>
  </Collapsible.Root>
{/if}
