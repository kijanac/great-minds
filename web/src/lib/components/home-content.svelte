<script lang="ts">
  import { goto } from "$app/navigation";
  import type { SessionId, SessionResponse, Uuid } from "@great-minds/domain";
  import { useQueryClient } from "@tanstack/svelte-query";
  import Download from "@lucide/svelte/icons/download";
  import Home from "@lucide/svelte/icons/home";
  import Share2 from "@lucide/svelte/icons/share-2";
  import TableOfContents from "@lucide/svelte/icons/table-of-contents";
  import { onDestroy, tick, untrack } from "svelte";
  import { cubicOut } from "svelte/easing";
  import { crossfade, fade } from "svelte/transition";

  import { auth } from "#lib/auth.svelte.ts";
  import ArticlePanel from "#lib/components/article-panel.svelte";
  import AttentionIndicator from "#lib/components/attention-indicator.svelte";
  import ConversationDelete from "#lib/components/conversation-delete.svelte";
  import IngestionFlow from "#lib/components/ingestion-flow.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import PanelHost from "#lib/components/panel-host.svelte";
  import VaultSwitcher from "#lib/components/vault-switcher.svelte";
  import SearchBar from "#lib/components/search-bar.svelte";
  import SessionThread from "#lib/components/session-thread.svelte";
  import SessionExport from "#lib/components/session-export.svelte";
  import ShareDialog from "#lib/components/share-dialog.svelte";
  import { conversationOutline } from "#lib/citations.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { useActiveJobs } from "#lib/hooks/use-active-job.svelte.ts";
  import { unsponsoredNotice, useMe } from "#lib/hooks/use-me.svelte.ts";
  import { useAttention } from "#lib/hooks/use-attention.svelte.ts";
  import { usePanelCard } from "#lib/hooks/use-panel-card.svelte.ts";
  import { usePanelContent } from "#lib/hooks/use-panel-content.svelte.ts";
  import { useConversationDeletion, useSessions } from "#lib/hooks/use-sessions.svelte.ts";
  import { activeVault, useVaultDetail, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import { ExportController } from "#lib/hooks/use-session-export.svelte.ts";
  import { Conversation } from "#lib/conversation.svelte.ts";
  import type { LinkDestination } from "#lib/markdown-links.ts";

  let {
    saved,
    lostVaultId,
    initialQuery,
    origin,
  }: {
    saved?: SessionResponse;
    lostVaultId?: Uuid;
    initialQuery?: string;
    origin?: string;
  } = $props();

  const readOnly = $derived(lostVaultId !== undefined);
  const queryClient = useQueryClient();
  const sessions = useSessions();
  const deletion = useConversationDeletion();
  const vaults = useVaults();
  const attention = useAttention();
  const activeJobs = useActiveJobs();
  const me = useMe();
  const initial = untrack(() => ({
    saved,
    initialQuery,
    origin,
  }));
  const card = usePanelCard();

  const session = new Conversation({
    saved: initial.saved,
    initialQuery: initial.initialQuery,
    origin: initial.origin
      ? {
          kind: "document",
          doc_path: initial.origin,
          origin_scope: "vault",
          passage: null,
        }
      : null,
    onCreated: handleSessionCreated,
  });
  onDestroy(session.destroy);
  const publication = new ExportController(
    () => session.sessionId,
    () => lostVaultId ?? activeVault.id,
  );
  let exportButton = $state<HTMLButtonElement | HTMLAnchorElement | null>(null);
  let contentsOpen = $state(false);
  async function closeExport() {
    publication.close();
    await tick();
    exportButton?.focus();
  }
  const exportBusy = $derived(session.phase !== "done");
  const hasOutline = $derived(conversationOutline(session.exchanges).length > 0);
  let query = $state(initial.initialQuery ?? session.exchanges[0]?.query ?? "");

  const [send, receive] = crossfade({
    duration: 280,
    easing: cubicOut,
  });
  const currentVault = $derived(vaults.data?.find((vault) => vault.id === activeVault.id) ?? null);

  const isActive = $derived(session.phase !== "idle");
  const vaultDetail = useVaultDetail(
    () => activeVault.id,
    () => isActive,
  );
  const panelQuery = usePanelContent(() => card.selectedCard);

  function handleSessionCreated(id: SessionId) {
    goto(`/sessions/${id}`, { shallow: true, replace: true });
    void sessions.refetch();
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
    if (!query.trim()) return;
    void session.ask(query);
  }
</script>

<PanelHost open={!!card.selectedCard} onClose={card.close}>
  {#snippet panel()}
    {#if card.selectedCard}
      <ArticlePanel
        card={card.selectedCard}
        trail={card.trail}
        content={panelQuery.data ?? null}
        loading={panelQuery.isLoading}
        context="agent"
        onClose={card.close}
        onFullScreen={card.maximize}
        focus={card.focus}
        passageHref={card.passageHref}
        onOpenPath={(path) => void goto(`/doc/${path}`)}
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
          in:fade={{ duration: 150 }}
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
            <ShareDialog subjectKind="session" subjectId={session.sessionId}>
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
          {/if}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={session.sessionId === null || exportBusy || publication.pending}
            title={exportBusy
              ? "Export is available when the conversation finishes saving"
              : "Export"}
            aria-label="Export conversation"
            bind:ref={exportButton}
            onclick={() => {
              card.close();
              publication.begin();
            }}
            class="shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold"
          >
            <Download size={15} />
          </Button>
          {#if session.sessionId}
            {@const id = session.sessionId}
            <ConversationDelete
              toolbar
              question={session.exchanges[0]?.query ?? ""}
              busy={deletion.pending === id}
              error={deletion.error}
              onDelete={async () => {
                await deletion.remove(id);
                await goto("/workbook", { replace: true });
              }}
            />
          {/if}
        </header>
      {/if}

      <main class="relative min-h-0 flex-1 overflow-hidden">
        {#if publication.open}
          <SessionExport {publication} onClose={() => void closeExport()} />
        {/if}
        <div class="h-full" hidden={publication.open}>
          {#if !isActive}
            <div
              class="absolute inset-0 flex flex-col items-center justify-center px-4 pb-12 md:px-10"
              out:fade={{ duration: 150 }}
            >
              <div class="mb-6 flex w-full max-w-[640px] items-center justify-center gap-1.5">
                {#if currentVault}
                  <Button
                    variant="outline"
                    href="/library"
                    aria-label={`${currentVault.name} library`}
                    class="h-auto min-w-0 shrink rounded-sm border-ink-border px-4 py-1.5 text-left font-mono text-[length:var(--text-chrome)] tracking-[0.14em] whitespace-normal text-warm-faint hover:border-gold-dim hover:text-warm"
                  >
                    <span class="min-w-0 [overflow-wrap:anywhere]">{currentVault.name}</span>
                  </Button>
                  <AttentionIndicator
                    status={attention.status}
                    count={attention.adminGroups.length}
                    onOpen={() => void goto("/attention")}
                  />
                {/if}
                <VaultSwitcher />
              </div>

              <div
                class="flex w-full max-w-[640px] items-center gap-3"
                out:send={{ key: "search-bar" }}
              >
                <div class="min-w-0 flex-1">
                  <SearchBar
                    bind:query
                    phase={session.phase}
                    onSubmit={submit}
                    recentSessions={sessions.data?.items ?? []}
                    sessionsLoading={sessions.isLoading}
                    submissionFailed={session.submissionFailed}
                    locked={!me.canUseModels}
                    onQueryChange={session.clearSubmissionFailure}
                    onSessionClick={(id) => void goto(`/sessions/${id}`)}
                    onViewAllSessions={() => void goto("/workbook")}
                  />
                </div>
              </div>
              {#if !me.canUseModels}
                <p
                  class="w-full max-w-[640px] font-mono text-[length:var(--text-chrome)] leading-[1.7] tracking-[0.04em] text-warm-faint"
                >
                  {unsponsoredNotice}
                </p>
              {/if}

              {#if currentVault?.owner_id === auth.userId}
                <div
                  class="flex min-h-[360px] w-full max-w-[800px] flex-col items-center justify-start pt-10"
                >
                  {#key currentVault.id}
                    <IngestionFlow
                      pipelineHref={activeJobs.href}
                      vaultId={currentVault.id}
                      vaultName={currentVault.name}
                      locked={!me.canUseModels}
                    />
                  {/key}
                </div>
              {/if}
            </div>
          {:else}
            <div class="flex h-full min-h-0 flex-col" in:fade={{ duration: 200, delay: 100 }}>
              <SessionThread
                bind:contentsOpen
                {session}
                activeCard={card.selectedCard?.label ?? null}
                {readOnly}
                vaultRole={readOnly ? null : (vaultDetail.data?.role ?? null)}
                panelDocked={!!card.selectedCard}
                onCardClick={vaultLinks.toggle}
                onOpenTrail={vaultLinks.openTrail}
                onOpenPath={vaultLinks.openPath}
                onLinkClick={vaultLinks.onLinkClick}
                {receive}
              />
            </div>
          {/if}
        </div>
      </main>
    </div>
  </div>
</PanelHost>
