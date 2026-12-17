<script lang="ts">
  import Home from "@lucide/svelte/icons/home";
  import type { Snippet } from "svelte";

  import AccountMenu from "#lib/components/account-menu.svelte";
  import ReadingPane from "#lib/components/reading-pane.svelte";

  import { Button } from "#lib/components/ui/button/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import { useMe } from "#lib/hooks/use-me.svelte.ts";

  let {
    label,
    viewport = $bindable(),
    onHome,
    onQuery,
    children,
    footer,
  }: {
    label: string;
    viewport?: HTMLElement;
    onHome: () => void;
    onQuery: (question: string) => void;
    children: Snippet;
    footer?: Snippet;
  } = $props();

  const me = useMe();
  let queryText = $state("");

  function submit() {
    const question = queryText.trim();
    if (!question) return;
    onQuery(question);
    queryText = "";
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === "Enter") submit();
    if (event.key === "Escape") {
      queryText = "";
      (event.currentTarget as HTMLInputElement).blur();
    }
  }
</script>

<div class="flex h-dvh flex-col overflow-hidden">
  <header
    class="flex shrink-0 items-center justify-between gap-1.5 border-b border-ink-subtle px-1.5 py-1.5 md:gap-3 md:px-4 md:py-3"
  >
    <div class="flex shrink-0 items-center gap-4">
      <Button
        variant="ghost"
        size="icon-xs"
        onclick={onHome}
        aria-label="home"
        class="size-11 text-muted-foreground hover:bg-transparent hover:text-gold md:size-6"
      >
        <Home class="size-[19px] stroke-[1.75] md:size-3.5" />
      </Button>
      <span
        title={label}
        class="hidden min-w-0 max-w-[280px] truncate font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase md:inline"
      >
        {label}
      </span>
    </div>

    <div
      class={`flex max-w-[400px] flex-1 items-center overflow-hidden rounded-sm border border-input bg-secondary focus-within:border-ring ${me.canUseModels ? "" : "opacity-45"}`}
    >
      <Input
        bind:value={queryText}
        onkeydown={handleKeydown}
        class="h-auto flex-1 rounded-none border-none bg-transparent px-3 py-[9px] font-serif text-[length:var(--text-small)] text-foreground caret-gold placeholder:text-input focus-visible:border-none focus-visible:ring-0 dark:bg-transparent"
        placeholder="Ask about this article..."
        aria-label="ask about this article"
        disabled={!me.canUseModels}
      />
      <Button
        onclick={submit}
        disabled={!me.canUseModels || !queryText.trim()}
        class="h-auto rounded-none bg-gold px-3 py-[9px] font-mono text-[length:var(--text-chrome)] font-medium tracking-[0.12em] text-primary-foreground hover:bg-gold-hover disabled:bg-interactive-ghost disabled:text-muted-foreground disabled:opacity-100"
      >
        ASK
      </Button>
    </div>
    <AccountMenu />
  </header>

  <ReadingPane label="Article" bind:ref={viewport}>
    {@render children()}
  </ReadingPane>

  {#if footer}
    {@render footer()}
  {/if}
</div>
