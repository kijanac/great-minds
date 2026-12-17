<script lang="ts">
  import { goto } from "$app/navigation";
  import type { SessionId, SessionOrigin, SessionResponse, Uuid } from "@great-minds/domain";
  import { useQueryClient } from "@tanstack/svelte-query";
  import Download from "@lucide/svelte/icons/download";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import Home from "@lucide/svelte/icons/home";
  import Share2 from "@lucide/svelte/icons/share-2";
  import TableOfContents from "@lucide/svelte/icons/table-of-contents";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import { onDestroy, tick, untrack } from "svelte";

  import { auth } from "#lib/auth.svelte.ts";
  import AccountMenu from "#lib/components/account-menu.svelte";
  import ArticlePanel from "#lib/components/article-panel.svelte";
  import AttentionIndicator from "#lib/components/attention-indicator.svelte";
  import ConversationDelete from "#lib/components/conversation-delete.svelte";
  import Gathering from "#lib/components/gathering.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import PanelHost from "#lib/components/panel-host.svelte";
  import Reveal from "#lib/components/reveal.svelte";
  import VaultRoll from "#lib/components/vault-roll.svelte";
  import VaultSwitcher from "#lib/components/vault-switcher.svelte";
  import SearchBar from "#lib/components/search-bar.svelte";
  import ReadingsShelf from "#lib/components/readings-shelf.svelte";
  import WorkbookConversations from "#lib/components/workbook-conversations.svelte";
  import type { AccountConversation } from "#lib/api/sessions.ts";
  import SessionThread from "#lib/components/session-thread.svelte";
  import SessionExport from "#lib/components/session-export.svelte";
  import ShareDialog from "#lib/components/share-dialog.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import { MENU_ITEM_CLASS, POPOVER_SURFACE_CLASS } from "#lib/control-styles.ts";
  import { unsponsoredNotice, useMe } from "#lib/hooks/use-me.svelte.ts";
  import { useAttention } from "#lib/hooks/use-attention.svelte.ts";
  import { useDocumentTitles } from "#lib/hooks/use-document-titles.svelte.ts";
  import { usePanelCard } from "#lib/hooks/use-panel-card.svelte.ts";
  import { usePanelContent } from "#lib/hooks/use-panel-content.svelte.ts";
  import {
    useAccountConversations,
    useConversationDeletion,
  } from "#lib/hooks/use-sessions.svelte.ts";
  import { useSettledText } from "#lib/hooks/use-settled-text.svelte.ts";
  import { useReferences } from "#lib/hooks/use-references.svelte.ts";
  import { useWorkbookList } from "#lib/hooks/use-workbook-list.svelte.ts";
  import { morph } from "#lib/morph.ts";
  import { activeVault, useVaultDetail, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import { ExportController } from "#lib/hooks/use-session-export.svelte.ts";
  import { Conversation } from "#lib/conversation.svelte.ts";
  import type { LinkDestination } from "#lib/markdown-links.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let {
    saved,
    vaultId,
    readOnly,
    initialQuery,
    origin,
  }: {
    saved?: SessionResponse;
    vaultId: Uuid | null;
    readOnly: boolean;
    initialQuery?: string;
    origin?: SessionOrigin;
  } = $props();

  const queryClient = useQueryClient();
  const list = useWorkbookList();
  let find = $state(list.previous?.find ?? "");
  const findText = useSettledText(() => find);
  const accountConversations = useAccountConversations(() =>
    list.current === "conversations" ? findText.value : "",
  );
  const readings = useReferences(() => (list.current === "readings" ? findText.value : ""));
  const conversationItems = $derived(
    accountConversations.data?.pages.flatMap((page) => page.items) ?? [],
  );
  const place = (conversation: AccountConversation) => {
    if (conversation.vault_name === null) return { label: "vault deleted", lost: true };
    const member = vaults.data?.some((vault) => vault.id === conversation.vault_id) ?? true;
    return member
      ? { label: conversation.vault_name, lost: false }
      : { label: `${conversation.vault_name} · read only`, lost: true };
  };
  function openFromList(href: string) {
    list.remember({ top: scroller?.scrollTop ?? 0, find });
    void goto(href);
  }
  let askBox: HTMLDivElement | null = $state(null);
  let scroller: HTMLDivElement | null = $state(null);
  const deletion = useConversationDeletion();
  const vaults = useVaults();
  const attention = useAttention();
  const me = useMe();
  const initial = untrack(() => ({
    saved,
    initialQuery,
    origin,
  }));
  const targetVault = () => vaultId ?? activeVault.id;
  const session = new Conversation({
    vault: targetVault,
    saved: initial.saved,
    initialQuery: initial.initialQuery,
    origin: initial.origin ?? null,
    onCreated: handleSessionCreated,
  });
  onDestroy(session.destroy);
  const conversationVault = () => session.vaultId ?? targetVault();
  const card = usePanelCard("vault", conversationVault);
  const publication = new ExportController(() => session.sessionId, conversationVault);
  let exportButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  let shareOpen = $state(false);
  let deleteOpen = $state(false);
  const beginExport = () => {
    card.close();
    publication.begin();
  };
  let hasOutline = $state(false);
  let contentsOpen = $state(false);
  async function closeExport() {
    publication.close();
    await tick();
    exportButton?.focus();
  }
  const exportBusy = $derived(session.phase !== "done");
  const exportDisabled = $derived(session.sessionId === null || exportBusy || publication.pending);
  let query = $state(initial.initialQuery ?? session.exchanges[0]?.query ?? "");

  const currentVault = $derived(
    vaults.data?.find((vault) => vault.id === conversationVault()) ?? null,
  );

  const isActive = $derived(session.phase !== "idle");
  const vaultDetail = useVaultDetail(conversationVault, () => isActive);
  const panelQuery = usePanelContent(conversationVault, () => card.selectedCard);
  const sourceTitle = useDocumentTitles(
    () => (readOnly ? null : session.vaultId),
    () => card.selectedCard,
    () => session.exchanges,
  );

  function handleSessionCreated(id: SessionId) {
    void goto(vaultHref(`/sessions/${id}`, session.vaultId), { shallow: true, replace: true });
    void queryClient.invalidateQueries({ queryKey: ["conversations"] });
  }

  const vaultLinks = $derived(
    readOnly
      ? {
          toggle: () => {},
          openTrail: () => {},
          openPath: () => {},
          onLinkClick: (link: LinkDestination, event: MouseEvent) => {
            if (link.kind === "wiki" || link.kind === "raw") event.preventDefault();
          },
        }
      : card,
  );

  function submit() {
    const question = query.trim();
    if (!question || !session.canAsk) return;
    morph({ "conv-title": askBox }, { "conv-title": '[data-morph="conv-title"]' }, async () => {
      void session.ask(question);
      await tick();
    });
  }

  const openReading = (url: string) =>
    readings.create(url, (reading) => void goto(`/refs/${reading.file_path}`));

  let lastList = untrack(() => list.current);
  $effect(() => {
    if (lastList !== list.current) find = "";
    lastList = list.current;
  });

  $effect(() => {
    if (scroller && list.previous) scroller.scrollTop = list.previous.top;
  });
</script>

<PanelHost open={!!card.selectedCard} onClose={card.close}>
  {#snippet panel()}
    {#if card.selectedCard}
      <ArticlePanel
        card={card.selectedCard}
        title={sourceTitle(card.selectedCard.label)}
        trail={card.trail}
        content={panelQuery.data ?? null}
        loading={panelQuery.isLoading}
        onClose={card.close}
        onFullScreen={card.maximize}
        focus={card.focus}
        passageHref={card.passageHref}
        onOpenPath={(path) => void goto(vaultHref(`/doc/${path}`, conversationVault()))}
        onLinkClick={card.onLinkClick}
      />
    {/if}
  {/snippet}

  <div class="relative flex h-dvh overflow-hidden">
    <div class="relative flex min-w-0 flex-1 flex-col overflow-hidden">
      {#if !isActive}
        <PageHeader />
      {:else}
        <header
          class="flex shrink-0 items-center gap-1.5 border-b border-ink-subtle bg-background/90 px-3 py-2 backdrop-blur-sm md:px-5"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            onclick={() => void goto("/")}
            aria-label="home"
            title="Home"
            class="shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold"
          >
            <Home size={15} />
          </Button>
          <span
            class="ml-1 min-w-0 flex-1 truncate font-mono text-[length:var(--text-chrome)] tracking-[0.12em] text-warm-ghost uppercase"
          >
            {readOnly
              ? "conversation · read only"
              : currentVault
                ? `${currentVault.name} · conversation`
                : "conversation"}
          </span>
          {#if hasOutline}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="In this conversation"
              title="In this conversation"
              onclick={() => (contentsOpen = true)}
              class={`shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold ${card.selectedCard ? "" : "min-[1200px]:hidden"}`}
            >
              <TableOfContents size={15} />
            </Button>
          {/if}
          {#if session.sessionId && !readOnly}
            <span class="hidden md:contents">
              <ShareDialog
                subjectKind="session"
                subjectId={session.sessionId}
                bind:open={shareOpen}
              >
                {#snippet trigger({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Share conversation"
                    title="Share"
                    class="shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold"
                  >
                    <Share2 size={15} />
                  </Button>
                {/snippet}
              </ShareDialog>
            </span>
          {/if}
          <span class="hidden md:contents">
            <Button
              variant="ghost"
              size="icon-sm"
              disabled={exportDisabled}
              title={exportBusy
                ? "Export is available when the conversation finishes saving"
                : "Export"}
              aria-label="Export conversation"
              bind:ref={exportButton}
              onclick={beginExport}
              class="shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold"
            >
              <Download size={15} />
            </Button>
          </span>
          {#if session.sessionId}
            {@const id = session.sessionId}
            <span class="hidden md:contents">
              <ConversationDelete
                bind:open={deleteOpen}
                toolbar
                question={session.exchanges[0]?.query ?? ""}
                busy={deletion.pending === id}
                error={deletion.error}
                onDelete={(done) =>
                  deletion.remove(id, () => {
                    done();
                    void goto("/?list=conversations", { replace: true });
                  })}
              />
            </span>
          {/if}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Conversation actions"
                  class="shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold md:hidden"
                >
                  <Ellipsis size={15} />
                </Button>
              {/snippet}
            </DropdownMenu.Trigger>
            <DropdownMenu.Content
              side="bottom"
              align="end"
              sideOffset={8}
              class={`w-auto min-w-0 p-1 ${POPOVER_SURFACE_CLASS}`}
            >
              {#if session.sessionId && !readOnly}
                <DropdownMenu.Item
                  onclick={() => requestAnimationFrame(() => (shareOpen = true))}
                  class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
                >
                  <Share2 class="size-3.5" />
                  share
                </DropdownMenu.Item>
              {/if}
              <DropdownMenu.Item
                disabled={exportDisabled}
                onclick={beginExport}
                class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
              >
                <Download class="size-3.5" />
                export
              </DropdownMenu.Item>
              {#if session.sessionId}
                <DropdownMenu.Item
                  onclick={() => requestAnimationFrame(() => (deleteOpen = true))}
                  class={`${MENU_ITEM_CLASS} cursor-pointer gap-2`}
                >
                  <Trash2 class="size-3.5" />
                  delete
                </DropdownMenu.Item>
              {/if}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <AccountMenu />
        </header>
      {/if}

      <main class="relative min-h-0 flex-1 overflow-hidden">
        {#if publication.open}
          <SessionExport {publication} onClose={() => void closeExport()} />
        {/if}
        <div class="h-full" hidden={publication.open}>
          {#if !isActive}
            <div bind:this={scroller} class="absolute inset-0 overflow-y-auto px-4 pb-24 md:px-10">
              <div
                class={`mx-auto grid w-full max-w-[640px] grid-cols-1 justify-items-center transition-[padding-top] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                  list.current ? "pt-6" : "pt-[clamp(24px,16vh-54px,116px)]"
                }`}
              >
                <Reveal open={!list.current}>
                  <Gathering class="mb-3 size-[42px]" />
                </Reveal>
                {#if currentVault}
                  <div class="mb-3.5 flex max-w-full min-w-0 items-center gap-2.5">
                    <span class="text-small text-warm-dim italic">asking</span>
                    <a
                      href="/library"
                      class="min-w-0 text-[1.1875rem] leading-[1.4] tracking-[-0.035em] text-gold hover:underline"
                    >
                      <VaultRoll name={currentVault.name} compact />
                    </a>
                    <AttentionIndicator
                      status={attention.status}
                      count={attention.adminGroups.length}
                      onOpen={() => void goto("/attention")}
                    />
                    <VaultSwitcher />
                  </div>
                {/if}

                <SearchBar
                  bind:query
                  bind:find
                  bind:box={askBox}
                  phase={session.phase}
                  list={list.current}
                  hasRecent={conversationItems.length > 0}
                  locked={!me.canUseModels}
                  submissionFailed={session.submissionFailed}
                  opening={readings.creating}
                  openError={readings.createError}
                  onSubmit={submit}
                  onQueryChange={session.clearSubmissionFailure}
                  onOpenList={(target) => void list.open(target)}
                  onShowList={(target) => void list.show(target)}
                  onCloseList={() => void list.close()}
                  onOpenUrl={openReading}
                >
                  {#snippet conversations(full)}
                    <WorkbookConversations
                      items={conversationItems}
                      active={full
                        ? list.current === "conversations" && find.trim() === findText.value
                        : !query.trim() && session.phase === "idle"}
                      {full}
                      filtered={findText.value !== ""}
                      loading={accountConversations.isLoading}
                      error={accountConversations.isError}
                      hasNextPage={accountConversations.hasNextPage}
                      fetchingNextPage={accountConversations.isFetchingNextPage}
                      deleting={deletion.pending}
                      deleteError={deletion.error}
                      {place}
                      onOpen={(item) =>
                        openFromList(vaultHref(`/sessions/${item.id}`, item.vault_id))}
                      onDelete={(conversation, done) => deletion.remove(conversation.id, done)}
                      onLoadMore={() => void accountConversations.fetchNextPage()}
                      onRetry={() => void accountConversations.refetch()}
                    />
                  {/snippet}
                  {#snippet readingsList()}
                    <ReadingsShelf
                      items={readings.items}
                      filtered={findText.value !== ""}
                      loading={readings.loading}
                      error={readings.error}
                      hasNextPage={readings.references.hasNextPage}
                      fetchingNextPage={readings.references.isFetchingNextPage}
                      onLoadMore={readings.references.fetchNextPage}
                      onOpen={(reading) => openFromList(`/refs/${reading.file_path}`)}
                    />
                  {/snippet}
                </SearchBar>
                {#if !me.canUseModels}
                  <p
                    class="mt-3 w-full font-mono text-[length:var(--text-chrome)] leading-[1.7] tracking-[0.04em] text-warm-faint"
                  >
                    {unsponsoredNotice}
                  </p>
                {/if}
              </div>
            </div>
          {:else}
            <div class="flex h-full min-h-0 flex-col">
              <SessionThread
                bind:hasOutline
                bind:contentsOpen
                {session}
                {sourceTitle}
                {readOnly}
                vaultRole={readOnly ? null : (vaultDetail.data?.role ?? null)}
                panelDocked={!!card.selectedCard}
                onCardClick={vaultLinks.toggle}
                onOpenTrail={vaultLinks.openTrail}
                onOpenPath={vaultLinks.openPath}
                onLinkClick={vaultLinks.onLinkClick}
              />
            </div>
          {/if}
        </div>
      </main>
    </div>
  </div>
</PanelHost>
