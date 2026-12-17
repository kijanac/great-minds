<script lang="ts">
  import Home from "@lucide/svelte/icons/home";
  import type { Snippet } from "svelte";

  import AccountMenu from "#lib/components/account-menu.svelte";
  import ReadingPane from "#lib/components/reading-pane.svelte";

  import { Button } from "#lib/components/ui/button/index.ts";
  import AskComposer from "#lib/components/ask-composer.svelte";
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

    <AskComposer
      article
      bind:value={queryText}
      onSubmit={submit}
      label="ask about this article"
      placeholder="Ask about this article…"
      disabled={!me.canUseModels}
    />
    <AccountMenu />
  </header>

  <ReadingPane label="Article" bind:ref={viewport}>
    {@render children()}
  </ReadingPane>

  {#if footer}
    {@render footer()}
  {/if}
</div>
