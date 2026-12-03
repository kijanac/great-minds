<script lang="ts">
  import Search from "@lucide/svelte/icons/search";
  import { tick, type Snippet } from "svelte";

  import ReplySubmissionError from "#lib/components/reply-submission-error.svelte";
  import Reveal from "#lib/components/reveal.svelte";
  import SegmentedToggle from "#lib/components/segmented-toggle.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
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

  let input: HTMLInputElement | null = $state(null);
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
    if (event.key === "Escape" && full) onCloseList();
  }}
/>

<div class="relative w-full max-w-[640px]">
  <div
    bind:this={box}
    data-morph="ask"
    class={`flex w-full items-center overflow-hidden border border-input bg-secondary transition-[border-radius,border-color] duration-300 focus-within:border-ring ${
      open ? "rounded-t-sm rounded-b-none border-b-transparent" : "rounded-sm"
    }`}
  >
    <Input
      bind:ref={input}
      bind:value={query}
      class="h-auto flex-1 rounded-none border-none bg-transparent px-[18px] py-[13px] font-serif text-[length:var(--text-body)] text-foreground caret-gold placeholder:text-input focus-visible:border-none focus-visible:ring-0 disabled:opacity-100 dark:bg-transparent"
      placeholder={locked ? "Paste a link to read…" : "Ask, or paste a link to read…"}
      onkeydown={(event) => event.key === "Enter" && submit()}
      oninput={onQueryChange}
      onfocus={() => (focused = true)}
      onblur={() => (focused = false)}
      disabled={inputDisabled}
      autofocus={!inputDisabled && !full}
    />
    <Button
      onclick={submit}
      disabled={!query.trim() || opening || (locked && url === null)}
      class="h-auto self-stretch rounded-none bg-gold px-[18px] font-mono text-[length:var(--text-chrome)] font-medium tracking-[0.1em] text-primary-foreground hover:bg-gold-hover disabled:bg-interactive-ghost disabled:text-muted-foreground disabled:opacity-100"
    >
      {url ? "read" : "ask"}
    </Button>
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
      <div class="flex flex-wrap items-center gap-x-3.5 border-b border-ink-subtle py-1">
        <label class="flex min-w-[min(100%,220px)] flex-1 items-center gap-2 text-muted-foreground">
          <Search size={15} class="shrink-0" />
          <input
            bind:value={find}
            aria-label={list === "readings" ? "Find a reading" : "Find a conversation"}
            placeholder={list === "readings" ? "Find a reading…" : "Find a conversation…"}
            autocomplete="off"
            class="min-w-0 flex-1 border-0 bg-transparent py-2 font-serif text-[length:var(--text-small)] text-warm outline-none placeholder:text-muted-foreground placeholder:italic"
          />
        </label>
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
          class="inline-flex min-h-9 items-center font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-muted-foreground hover:text-gold"
          >close</button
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
