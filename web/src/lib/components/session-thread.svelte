<script lang="ts">
  import type { DocumentLookup } from "#lib/hooks/use-document-titles.svelte.ts";
  import { page } from "$app/state";
  import { Dialog } from "bits-ui";
  import type { MemberRole } from "@great-minds/domain";
  import { tick } from "svelte";

  import AnswerBlock from "#lib/components/answer-block.svelte";
  import ConversationAbout from "#lib/components/conversation-about.svelte";
  import CopyAnswer from "#lib/components/copy-answer.svelte";
  import ConversationOutline from "#lib/components/conversation-outline.svelte";
  import { conversationOutline } from "#lib/citations.ts";
  import FollowUpBar from "#lib/components/follow-up-bar.svelte";
  import OnboardingHint, {
    dismissOnboardingHint,
    onboardingHintSeen,
  } from "#lib/components/onboarding-hint.svelte";
  import PromoteButton from "#lib/components/promote-button.svelte";
  import ReadingPane from "#lib/components/reading-pane.svelte";
  import SelectionPopover from "#lib/components/selection-popover.svelte";
  import SessionTitle from "#lib/components/session-title.svelte";
  import SessionTurn from "#lib/components/session-turn.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { unsponsoredNotice, useMe } from "#lib/hooks/use-me.svelte.ts";
  import type { Conversation } from "#lib/conversation.svelte.ts";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import { sessionOriginHref } from "#lib/session-origin.ts";
  import { passageMark, revealPassage } from "#lib/passage-navigation.ts";
  import type { ReadingTrail } from "#lib/research-steps.ts";
  import { provideSourceOpener } from "#lib/source-opener.ts";
  import type { Exchange, SelectionInfo, SourceRef } from "#lib/types.ts";
  import { displayTitle } from "#lib/utils.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let {
    session,
    lookup,
    vaultRole = null,
    readOnly = false,
    panelDocked = false,
    onCardClick,
    onOpenTrail,
    onOpenPath,
    onLinkClick,
    hasOutline = $bindable(false),
    contentsOpen = $bindable(false),
  }: {
    session: Conversation;
    lookup: DocumentLookup;
    vaultRole?: MemberRole | null;
    readOnly?: boolean;
    panelDocked?: boolean;
    onCardClick: (source: SourceRef) => void;
    onOpenTrail: (trail: ReadingTrail) => void;
    onOpenPath: (path: string, chunk: number | null) => void;
    onLinkClick: MarkdownLinkClick;
    hasOutline?: boolean;
    contentsOpen?: boolean;
  } = $props();

  const me = useMe();

  const opener = provideSourceOpener({
    openTrail: (trail) => onOpenTrail(trail),
    toggle: (source) => onCardClick(source),
    openPath: (path, chunk) => onOpenPath(path, chunk),
    followLink: (link, event) => onLinkClick(link, event),
  });

  const readMore = (exchange: Exchange) => {
    const seen = new Set<string>();
    return exchange.sources
      .filter((source) => {
        if (source.type !== "article" || source.pending || seen.has(source.label)) return false;
        seen.add(source.label);
        return true;
      })
      .slice(0, 3);
  };

  let scrollable = $state(false);
  const outline = $derived(scrollable ? conversationOutline(session.exchanges) : []);

  const outlineTarget = (id: string, heading: number) => {
    const section = document.getElementById(id);
    return heading < 0
      ? section
      : section?.querySelectorAll<HTMLElement>("[data-answer] h2, [data-answer] h3")[heading];
  };

  function jump(id: string, heading: number) {
    outlineTarget(id, heading)?.scrollIntoView({
      block: "start",
      behavior: "smooth",
    });
  }

  let activeOutline = $state(-1);
  let spyFrame = 0;

  function updateActiveOutline() {
    if (!viewport) return;
    const view = viewport.getBoundingClientRect();
    const atBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 2;
    const line = atBottom ? view.bottom : view.top + 96;
    let active = -1;
    outline.forEach((entry, index) => {
      const target = outlineTarget(entry.id, entry.heading);
      if (target && target.getBoundingClientRect().top <= line) active = index;
    });
    activeOutline = active;
  }

  function spyOutline() {
    cancelAnimationFrame(spyFrame);
    spyFrame = requestAnimationFrame(updateActiveOutline);
  }

  $effect(() => {
    hasOutline = outline.length > 0;
    if (!hasOutline) contentsOpen = false;
    spyOutline();
    return () => cancelAnimationFrame(spyFrame);
  });

  const origin = $derived(session.origin);
  let viewport: HTMLElement | undefined = $state();
  let content: HTMLDivElement | undefined = $state();
  let following = false;
  let previousScrollTop = 0;

  function followBottom(behavior: ScrollBehavior = "instant") {
    viewport?.scrollTo({
      top: viewport.scrollHeight,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : behavior,
    });
  }

  function handleScroll() {
    if (!viewport) return;
    spyOutline();
    const bottom = viewport.scrollHeight - viewport.clientHeight;
    if (viewport.scrollTop < Math.min(previousScrollTop, bottom)) {
      following = false;
    } else if (bottom - viewport.scrollTop < 32 && session.phase !== "done") {
      following = true;
    }
    previousScrollTop = viewport.scrollTop;
  }

  let followUpDraft = $state("");
  let chips = $state<string[]>([]);
  let popover = $state<SelectionInfo | null>(null);

  async function submitFollowUp() {
    const draft = followUpDraft;
    const selectedChips = [...chips];
    const question = [...selectedChips.map((chip) => `re: "${chip}"`), draft.trim()]
      .filter(Boolean)
      .join(" — ");
    const previous = session.exchanges.at(-1)?.id;
    const accepted = session.ask(question);
    if (session.exchanges.at(-1)?.id !== previous) {
      await tick();
      following = true;
      followBottom("smooth");
    }
    if (!(await accepted)) return;
    if (followUpDraft === draft) followUpDraft = "";
    if (selectedChips.every((chip, index) => chips[index] === chip))
      chips = chips.slice(selectedChips.length);
  }

  function clearSelection() {
    popover = null;
    window.getSelection()?.removeAllRanges();
  }

  $effect(() => {
    if (!content || !viewport) return;
    const observer = new ResizeObserver(() => {
      if (!content || !viewport) return;
      scrollable = content.offsetHeight > viewport.clientHeight;
      if (following && session.phase === "streaming") followBottom();
      spyOutline();
    });
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (session.phase !== "done") return;
    void tick().then(() => {
      if (following && viewport) {
        const last = session.exchanges.at(-1);
        const prose =
          last?.status === "completed"
            ? content?.querySelector(`#exchange-${last.id} [data-answer] .answer-prose`)
            : null;
        if (!prose) followBottom();
        else
          viewport.scrollTop += Math.max(
            0,
            prose.getBoundingClientRect().bottom - viewport.getBoundingClientRect().bottom,
          );
      }
      following = false;
    });
  });
  const originHref = $derived(
    origin &&
      session.sessionId &&
      (!readOnly || (origin.kind === "document" && origin.origin_scope === "personal"))
      ? sessionOriginHref(origin, session.sessionId, session.vaultId)
      : null,
  );

  let focusedThread: string | null = null;
  $effect(() => {
    const target = page.url.searchParams.get("thread");
    if (!target || focusedThread === target) return;
    const thread = session.exchanges
      .flatMap((exchange) => exchange.btws)
      .find((btw) => btw.sessionId === target);
    if (!thread) return;
    focusedThread = target;
    void tick().then(() => {
      const mark = passageMark(thread.id);
      const element = mark ?? document.getElementById(`thread-${target}`);
      if (element) revealPassage(element);
    });
  });
  const showHint = $derived(
    !readOnly &&
      !onboardingHintSeen() &&
      !origin?.passage &&
      session.phase === "done" &&
      !session.submissionFailed &&
      session.exchanges.length === 1 &&
      (session.exchanges[0]?.error === null || session.exchanges[0]?.error === undefined),
  );

  function handleSelectionChange() {
    if (!popover) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return;
    if (document.querySelector("[data-popover]")?.contains(document.activeElement)) return;
    popover = null;
  }
</script>

<svelte:document onselectionchange={handleSelectionChange} />

<ReadingPane label="Conversation" bind:ref={viewport} onscroll={handleScroll}>
  <div
    bind:this={content}
    data-lean
    class="relative mx-auto max-w-[740px] px-5 pt-6 pb-8 max-[360px]:px-4 md:px-10 md:pt-10"
  >
    {#if hasOutline && !panelDocked}
      <aside
        class="absolute top-0 right-[calc(100%+1rem)] hidden h-full w-[190px] min-[1200px]:block"
      >
        <nav
          aria-label="in this conversation"
          class="sticky top-9 font-mono text-[length:var(--text-chrome)] leading-[1.5]"
        >
          <div class="mb-2.5 tracking-[0.14em] text-gold-muted uppercase">In this conversation</div>
          <ConversationOutline
            entries={outline}
            active={activeOutline}
            onJump={(entry) => jump(entry.id, entry.heading)}
          />
        </nav>
      </aside>
    {/if}
    <SessionTitle {session} {readOnly} canGenerate={me.canUseModels} />
    {#if origin}
      <ConversationAbout {origin} title={session.originTitle} href={originHref} />
    {/if}

    {#each session.exchanges as exchange, index (exchange.id)}
      <SessionTurn
        {exchange}
        id={`exchange-${exchange.id}`}
        opening={index === 0}
        onOpen={(source) => opener.openSource(exchange, source)}
        onRetry={!readOnly && session.retryTarget?.exchange.id === exchange.id
          ? () => session.retry(exchange.id)
          : undefined}
      >
        {#snippet body(text)}
          <AnswerBlock
            {text}
            citations={exchange.citations}
            exchangeId={exchange.id}
            btws={exchange.btws}
            streaming={exchange.status === "running" && session.phase !== "finalizing"}
            {panelDocked}
            {readOnly}
            onSelection={(info) => (popover = info)}
            onBtwDismiss={session.dismissBtw}
            {onLinkClick}
            citationVault={readOnly ? null : session.vaultId}
            onCitation={(citation) => opener.openCitation(exchange, citation.href)}
            {lookup}
          />
        {/snippet}
        {#if exchange.answer && (exchange.status === "completed" || exchange.status === "stopped")}
          {@const more = readMore(exchange)}
          <div
            class="mt-5 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 border-t border-dashed border-ink-subtle pt-3"
          >
            {#if !readOnly && session.vaultId && more.length > 0}
              <div class="font-serif text-[length:var(--text-small)] leading-[1.7]">
                <span class="mr-2 font-mono text-[10px] tracking-[0.14em] text-gold-muted uppercase"
                  >Read more</span
                >{#each more as source, position (source.label)}{#if position > 0}<span
                      class="mx-1.5 text-ink-border">·</span
                    >{/if}<a
                    href={vaultHref(`/doc/${source.label}`, session.vaultId)}
                    class="text-gold-muted underline decoration-gold-dim underline-offset-[3px] hover:text-gold"
                    >{displayTitle(source.label, lookup(source.label)?.title ?? null)}</a
                  >{/each}
              </div>
            {/if}
            <div class="ml-auto flex items-center gap-2">
              <CopyAnswer answer={exchange.answer} />
              {#if session.sessionId && session.vaultId && (vaultRole === "owner" || vaultRole === "editor")}
                <PromoteButton
                  vaultId={session.vaultId}
                  sessionId={session.sessionId}
                  exchangeId={exchange.id}
                  role={vaultRole}
                  locked={!me.canUseModels}
                />
              {/if}
            </div>
          </div>
        {/if}
      </SessionTurn>
    {/each}
  </div>
</ReadingPane>

{#if showHint}
  <OnboardingHint>
    highlight text to <span class="text-warm-dim">add to reply</span> or ask with
    <span class="text-btw">btw</span>
  </OnboardingHint>
{/if}

{#if session.connectionError || session.phase === "finalizing" || session.activity?.status === "admitting"}
  <div
    role="status"
    class="shrink-0 px-4 py-3 font-mono text-[length:var(--text-chrome)] text-warm-faint md:px-10"
  >
    <div data-lean class="mx-auto flex max-w-[740px] flex-wrap items-baseline gap-3">
      {#if session.connectionError}
        <span>{session.connectionError}</span>
        <Button
          variant="link"
          class="h-auto p-0 font-mono text-[length:var(--text-chrome)] text-gold"
          onclick={session.reconnect}>Reconnect</Button
        >
      {:else}
        {session.activity?.status === "admitting"
          ? "Saving question…"
          : "Saving response… You can follow up when it is saved."}
      {/if}
    </div>
  </div>
{/if}

{#if readOnly}
  <div
    class="shrink-0 border-t border-ink-subtle pt-3 px-4 pb-[max(0.875rem,env(safe-area-inset-bottom))] md:px-10"
  >
    <p
      data-lean
      role="status"
      class="mx-auto w-full max-w-[720px] font-mono text-[length:var(--text-chrome)] leading-[1.7] tracking-[0.04em] text-warm-faint"
    >
      You no longer have access to this conversation’s vault. You can still read and export it.
    </p>
  </div>
{:else if session.phase !== "idle"}
  <FollowUpBar
    bind:value={followUpDraft}
    {chips}
    disabled={session.phase !== "done" || !me.canUseModels}
    submissionFailed={session.submissionFailed}
    stopStatus={session.stopStatus}
    finalizing={session.phase === "finalizing"}
    onStop={session.canStop ? session.stop : undefined}
    onValueChange={session.clearSubmissionFailure}
    onRemoveChip={(index) => {
      session.clearSubmissionFailure();
      chips = chips.filter((_, itemIndex) => itemIndex !== index);
    }}
    onSubmit={submitFollowUp}
  />
  {#if !me.canUseModels}
    <p
      data-lean
      class="mx-auto w-full max-w-[720px] px-4 pb-4 font-mono text-[length:var(--text-chrome)] leading-[1.7] tracking-[0.04em] text-warm-faint"
    >
      {unsponsoredNotice}
    </p>
  {/if}
{/if}

<Dialog.Root bind:open={contentsOpen}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-[180] bg-black/20" />
    <Dialog.Content
      class="fixed inset-x-0 bottom-0 z-[200] mx-auto max-h-[70dvh] w-full max-w-[560px] overflow-y-auto rounded-t-md border border-b-0 border-ink-border bg-ink-panel px-5 pt-2.5 pb-[max(1.25rem,env(safe-area-inset-bottom))] font-mono text-[length:var(--text-chrome)] leading-[1.5] shadow-[0_-10px_30px_rgba(40,30,10,0.18)] duration-300 outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-bottom data-[state=open]:animate-in data-[state=open]:slide-in-from-bottom"
    >
      <div aria-hidden="true" class="mx-auto mb-3 h-1 w-9 rounded-full bg-ink-border"></div>
      <Dialog.Title class="mb-1 tracking-[0.14em] text-gold-muted uppercase"
        >In this conversation</Dialog.Title
      >
      <ConversationOutline
        entries={outline}
        active={activeOutline}
        touch
        onJump={(entry) => {
          contentsOpen = false;
          requestAnimationFrame(() => jump(entry.id, entry.heading));
        }}
      />
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

{#if popover && !readOnly}
  {@const selection = popover}
  <SelectionPopover
    info={selection}
    onDismiss={() => (popover = null)}
    onFollowUp={() => {
      session.clearSubmissionFailure();
      chips = [...chips, selection.passage.quote];
      clearSelection();
      dismissOnboardingHint();
    }}
    onBtw={() => {
      session.startBtw(selection);
      clearSelection();
      dismissOnboardingHint();
    }}
  />
{/if}
