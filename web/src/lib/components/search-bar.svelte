<script lang="ts">
  import Search from "@lucide/svelte/icons/search";
  import X from "@lucide/svelte/icons/x";
  import { tick, type Snippet } from "svelte";

  import ReplySubmissionError from "#lib/components/reply-submission-error.svelte";
  import Reveal from "#lib/components/reveal.svelte";
  import SegmentedToggle from "#lib/components/segmented-toggle.svelte";
  import AskComposer from "#lib/components/ask-composer.svelte";
  import type { WorkbookList } from "#lib/hooks/use-workbook-list.svelte.ts";
  import type { Phase } from "#lib/types.ts";

  let {
    query = $bindable(),
    find = $bindable(),
    phase,
    list,
    hasRecent,
    locked = false,
    submissionFailed = false,
    opening = false,
    openError = null,
    box = $bindable(null),
    onSubmit,
    onQueryChange,
    onOpenList,
    onShowList,
    onCloseList,
    onOpenUrl,
    conversations,
    readingsList,
  }: {
    query: string;
    find: string;
    phase: Phase;
    list: WorkbookList | null;
    hasRecent: boolean;
    locked?: boolean;
    submissionFailed?: boolean;
    opening?: boolean;
    openError?: string | null;
    box?: HTMLDivElement | null;
    onSubmit: () => void;
    onQueryChange?: () => void;
    onOpenList: (list: WorkbookList) => void;
    onShowList: (list: WorkbookList) => void;
    onCloseList: () => void;
    onOpenUrl: (url: string) => void;
    conversations: Snippet<[boolean]>;
    readingsList: Snippet;
  } = $props();

  let input: HTMLTextAreaElement | null = $state(null);
  let search = $state<HTMLInputElement>();
  let focused = $state(false);
  const inputDisabled = $derived(phase !== "idle");
  const full = $derived(list !== null);
  const url = $derived.by(() => {
    const value = query.trim();
    if (!/^https?:\/\/\S+$/.test(value)) return null;
    try {
      return new URL(value);
    } catch {
      return null;
    }
  });
  const open = $derived(
    !full && focused && !inputDisabled && (url !== null || (!query.trim() && hasRecent)),
  );
  const showsConversations = $derived(full ? list === "conversations" : url === null);

  $effect(() => {
    if (!inputDisabled && !full) void tick().then(() => input?.focus());
  });

  function submit() {
    if (url) onOpenUrl(url.href);
    else if (!locked && query.trim()) onSubmit();
  }
</script>

<svelte:window
  onkeydown={(event) => {
    if (!event.defaultPrevented && event.key === "Escape" && full) onCloseList();
  }}
/>

<div class="relative w-full max-w-[640px]">
  <div bind:this={box} data-morph="ask">
    <AskComposer
      bind:input
      bind:value={query}
      {open}
      reading={url !== null}
      label={locked ? "Paste a link to read" : "Ask a question or paste a link"}
      placeholder={locked ? "Paste a link to read…" : "Ask, or paste a link to read…"}
      onFocus={(value) => (focused = value)}
      onInput={onQueryChange}
      onSubmit={submit}
      disabled={inputDisabled}
      blocked={opening || (locked && url === null)}
    />
  </div>

  {#if submissionFailed}
    <ReplySubmissionError class="mt-2 px-1" onRetry={onSubmit} />
  {/if}

  <div
    class={`overflow-hidden transition-[margin,background-color,border-color] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
      full
        ? "mt-5 border border-transparent bg-transparent"
        : open
          ? "absolute top-full right-0 left-0 z-50 rounded-b-sm border border-input border-t-ink-subtle bg-secondary"
          : "hidden"
    }`}
  >
    <Reveal open={full}>
      <div class="flex flex-wrap items-center gap-x-3.5 border-b border-ink-subtle">
        <div
          class="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-muted-foreground max-sm:basis-full"
        >
          <Search size={15} class="shrink-0" />
          <input
            bind:this={search}
            bind:value={find}
            aria-label={list === "readings" ? "Find a reading" : "Find a conversation"}
            placeholder={list === "readings" ? "Find a reading…" : "Find a conversation…"}
            autocomplete="off"
            class="min-w-0 flex-1 border-0 bg-transparent py-2 font-serif text-base text-warm outline-none placeholder:text-muted-foreground placeholder:italic sm:text-[length:var(--text-small)]"
          />
          {#if find}
            <button
              type="button"
              class="min-h-11 min-w-11 font-mono text-[11px] text-gold hover:text-gold-hover"
              aria-label="Clear search"
              onclick={() => {
                find = "";
                search?.focus();
              }}>clear</button
            >
          {/if}
        </div>
        {#if list}
          <SegmentedToggle
            label="workbook"
            options={["conversations", "readings"] as const}
            value={list}
            onChange={onShowList}
          />
        {/if}
        <button
          type="button"
          onclick={onCloseList}
          aria-label="Close Workbook list"
          class="ml-auto inline-flex size-11 items-center justify-end pr-0.5 text-warm-faint hover:text-gold"
          ><X size={18} /></button
        >
      </div>
    </Reveal>

    <Reveal open={!full && url !== null}>
      <button
        type="button"
        onmousedown={(event) => event.preventDefault()}
        onclick={() => url && onOpenUrl(url.href)}
        disabled={opening}
        class="grid w-full grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3.5 px-[18px] py-2.5 text-left hover:bg-ink-raised focus-visible:bg-ink-raised focus-visible:outline-none"
      >
        <span class="font-serif text-[length:var(--text-small)] text-gold"
          >{opening ? "Opening…" : "Open as a reading →"}</span
        >
        <span class="font-mono text-[length:var(--text-chrome)] text-muted-foreground"
          >{url?.host}</span
        >
      </button>
      {#if openError}
        <p class="px-[18px] pb-2 font-mono text-[length:var(--text-chrome)] text-destructive">
          {openError}
        </p>
      {/if}
    </Reveal>

    <Reveal open={showsConversations}>
      {@render conversations(full)}
    </Reveal>

    <Reveal open={full && list === "readings"}>
      <div class="pt-4">{@render readingsList()}</div>
    </Reveal>

    <Reveal open={!full && url === null}>
      <div class="flex justify-between border-t border-ink-subtle">
        {#each ["conversations", "readings"] as const as target (target)}
          <button
            type="button"
            onmousedown={(event) => event.preventDefault()}
            onclick={() => onOpenList(target)}
            class="px-[18px] py-2 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-muted-foreground hover:text-gold focus-visible:text-gold focus-visible:outline-none"
            >{target === "conversations" ? "all conversations" : "readings"}</button
          >
        {/each}
      </div>
    </Reveal>
  </div>
</div>
