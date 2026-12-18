<script lang="ts">
  import { goto, snapshot } from "$app/navigation";
  import { page } from "$app/state";
  import { NotFound, Forbidden, type Uuid } from "@great-minds/domain";
  import { onDestroy, tick, untrack } from "svelte";

  import { run } from "#lib/api/app.ts";
  import type { DocumentScope } from "#lib/api/doc.ts";
  import { postUserSuggestion, type UserSuggestionResult } from "#lib/api/ingest.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import { DocThreads } from "#lib/doc-threads.svelte.ts";
  import ArticleChrome from "#lib/components/article-chrome.svelte";
  import ArticlePanel from "#lib/components/article-panel.svelte";
  import ArticleView from "#lib/components/article-view.svelte";
  import OnboardingHint, {
    dismissOnboardingHint,
    onboardingHintSeen,
  } from "#lib/components/onboarding-hint.svelte";
  import PanelHost from "#lib/components/panel-host.svelte";
  import { arriveAt, readingPosition, restoreReadingPosition } from "#lib/passage-navigation.ts";
  import SelectionPopover from "#lib/components/selection-popover.svelte";
  import SuggestionForm, { type SuggestionPayload } from "#lib/components/suggestion-form.svelte";
  import { ErrorState, LoadingState, Opening } from "#lib/components/ui/feedback/index.ts";
  import { useReferencePromotion } from "#lib/hooks/use-reference-promotion.svelte.ts";
  import { activeVault, useVaultDetail, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import {
    useArticleLinks,
    useArticleLinksForReader,
    useDocument,
    usePersonalDocument,
    useSourceDocument,
  } from "#lib/hooks/use-document.svelte.ts";
  import { useDocumentTitles } from "#lib/hooks/use-document-titles.svelte.ts";
  import { usePanelCard } from "#lib/hooks/use-panel-card.svelte.ts";
  import { usePanelContent } from "#lib/hooks/use-panel-content.svelte.ts";
  import type { SelectionInfo } from "#lib/types.ts";
  import { provideSourceOpener } from "#lib/source-opener.ts";
  import { displayTitle } from "#lib/utils.ts";
  import { vaultHref } from "#lib/vault-selection.ts";

  let {
    path = null,
    sourceId = null,
    scope,
    vaultId,
  }: {
    path?: string | null;
    sourceId?: Uuid | null;
    scope: DocumentScope;
    vaultId: Uuid | null;
  } = $props();

  let popover = $state<SelectionInfo | null>(null);
  let suggestionTarget = $state<SelectionInfo | null>(null);
  const initialPath = untrack(() => path);
  const initialSourceId = untrack(() => sourceId);
  const readerScope = untrack(() => scope);
  const vaults = useVaults();
  const readerVault = untrack(() => vaultId);
  const threadsFor = (docPath: string) =>
    readerVault === null ? null : new DocThreads(readerVault, docPath, readerScope);
  const card = usePanelCard(readerScope, () => readerVault);
  provideSourceOpener(card);
  let btwPath: string | null = initialPath;
  let docThreads = $state<DocThreads | null>(initialPath === null ? null : threadsFor(initialPath));
  const documentQuery =
    initialSourceId !== null
      ? useSourceDocument(
          () => readerVault,
          () => initialSourceId,
        )
      : readerScope === "personal"
        ? usePersonalDocument(() => path)
        : useDocument(
            () => readerVault,
            () => path,
          );
  const promotion = useReferencePromotion();
  const document = $derived(documentQuery.data?.article ?? null);
  const body = $derived(documentQuery.data?.body ?? null);
  const resolvedPath = $derived(document?.file_path ?? path ?? "");
  const { preview, link: articleLink } = useArticleLinksForReader(
    readerScope === "vault" ? readerVault : null,
    initialPath,
  );
  const label = $derived(displayTitle(resolvedPath, document?.title ?? preview?.title));
  const wikiSlug = $derived(
    readerScope === "vault" && resolvedPath.startsWith("wiki/") && resolvedPath.endsWith(".md")
      ? resolvedPath.slice("wiki/".length, -".md".length)
      : null,
  );
  const vaultDetail = useVaultDetail(
    () => readerVault,
    () => wikiSlug !== null,
  );
  const suggestionMode = $derived<UserSuggestionResult["mode"] | null>(
    vaultDetail.data?.role === "owner"
      ? "ingested"
      : vaultDetail.data?.role === "editor"
        ? "proposed"
        : null,
  );
  const articleLinks = useArticleLinks(
    () => readerVault,
    () => (readerScope === "vault" && resolvedPath.startsWith("wiki/") ? resolvedPath : null),
  );
  const showHint = $derived(!onboardingHintSeen() && body !== null && docThreads !== null);
  const selectedVault = $derived(vaults.data?.find((vault) => vault.id === activeVault.id) ?? null);
  const promotionAction = $derived(
    readerScope === "personal" && selectedVault?.owner_id === auth.userId
      ? {
          vaultName: selectedVault.name,
          pending: promotion.pending,
          error: promotion.error,
          onPromote: promotePersonalReference,
        }
      : null,
  );

  const lookup = useDocumentTitles(
    () => (readerScope === "vault" ? readerVault : null),
    () => card.selectedCard,
    () => docThreads?.threads.flatMap((thread) => thread.exchanges) ?? [],
    () => (wikiSlug ? (body ?? "") : ""),
  );
  const panelQuery = usePanelContent(
    () => readerVault,
    () => card.selectedCard,
    readerScope,
  );

  let viewport = $state<HTMLElement>();
  const capture = () =>
    viewport && document ? { id: document.id, place: readingPosition(viewport) } : null;
  let saved = $state.raw<ReturnType<typeof capture>>(null);
  const position = $derived(saved && saved.id === document?.id ? saved.place : null);
  snapshot({
    id: `article:${readerScope}:${readerVault}`,
    capture,
    restore: (value) => (saved = value),
    reset: () => (saved = null),
  });

  $effect(() => {
    if (position && viewport) return restoreReadingPosition(viewport, position);
  });

  let focusedThread: string | null = null;
  $effect(() => {
    const target = page.url.searchParams.get("thread");
    const threads = docThreads;
    if (!target || body === null || !threads || threads.loading || focusedThread === target) return;
    const thread = threads.threads.find((item) => item.sessionId === target);
    if (!thread) return;
    focusedThread = target;
    void tick().then(() => threads.jumpTo(thread.id, { scroll: !position }));
  });

  onDestroy(() => docThreads?.destroy());

  $effect(() => {
    // The body just (re)mounted: re-check which thread anchors resolve to a
    // rendered block so the header panel can drop the jump affordance for
    // unresolvable ones.
    if (body === null) return;
    void tick().then(() => {
      requestAnimationFrame(() => docThreads?.refreshJumpable());
    });
  });

  $effect(() => {
    const currentPath = resolvedPath;
    if (currentPath === "" || currentPath === btwPath) return;
    docThreads?.destroy();
    btwPath = currentPath;
    docThreads = threadsFor(currentPath);
    popover = null;
    suggestionTarget = null;
  });

  function startBtw() {
    if (!popover || !docThreads) return;
    docThreads.startThread(popover);
    dismissOnboardingHint();
    popover = null;
    window.getSelection()?.removeAllRanges();
  }

  function startSuggestion() {
    if (!popover || !suggestionMode) return;
    suggestionTarget = popover;
    dismissOnboardingHint();
    popover = null;
    window.getSelection()?.removeAllRanges();
  }

  async function submitSuggestion(
    payload: SuggestionPayload,
    anchoredTo: string,
    anchoredSection: string,
  ): Promise<UserSuggestionResult["mode"]> {
    if (readerVault === null) throw new Error("No vault selected");
    const result = await run(
      postUserSuggestion(readerVault, {
        ...payload,
        anchoredTo,
        anchoredSection,
      }),
    );
    return result.mode;
  }

  function promotePersonalReference() {
    const target = activeVault.id;
    if (target)
      promotion.promote(
        target,
        resolvedPath,
        (promoted) => void goto(vaultHref(`/source/${promoted.id}`, target)),
      );
  }

  $effect(() => {
    const hash = page.url.hash;
    const renderedBody = body;
    const currentPath = resolvedPath;
    if (!hash || renderedBody === null || !currentPath) return;

    void tick().then(() => {
      if (!position) arriveAt(hash);
    });
  });
</script>

{#if documentQuery.isPending && !preview}
  <Opening />
{:else}
  <PanelHost open={!!card.selectedCard} onClose={card.close}>
    {#snippet panel()}
      {#if card.selectedCard}
        <ArticlePanel
          card={card.selectedCard}
          title={lookup(card.selectedCard.label)?.title ?? null}
          trail={card.trail}
          content={panelQuery.data ?? null}
          loading={panelQuery.isLoading}
          onClose={card.close}
          onFullScreen={card.maximize}
          focus={card.focus}
          passageHref={card.passageHref}
          onOpenPath={card.openPath}
          onLinkClick={card.onLinkClick}
        />
      {/if}
    {/snippet}

    <ArticleChrome
      bind:viewport
      {label}
      onHome={() => void goto("/")}
      onQuery={(question) =>
        void goto(
          vaultHref(
            `/?${new URLSearchParams({ origin: resolvedPath, origin_scope: readerScope })}`,
            readerScope === "vault" ? readerVault : activeVault.id,
          ),
          { state: { articleQuestion: question } },
        )}
    >
      {#snippet footer()}
        {#if suggestionTarget && suggestionMode && wikiSlug}
          {@const slug = wikiSlug}
          {@const excerpt = suggestionTarget.excerpt}
          <SuggestionForm
            articleLabel={label}
            anchoredSection={excerpt}
            expectedMode={suggestionMode}
            onSubmit={(payload) => submitSuggestion(payload, slug, excerpt)}
            onClose={() => (suggestionTarget = null)}
          />
        {:else if showHint}
          <OnboardingHint>
            highlight text to ask with <span class="text-btw">btw</span
            >{#if suggestionMode}{" or suggest a change"}{/if}
          </OnboardingHint>
        {/if}
      {/snippet}

      {#if documentQuery.isPending && preview}
        <article data-lean class="mx-auto max-w-[740px] px-4 pt-6 md:px-10">
          <header class="mb-10">
            <h1 class="editorial-title mb-3 text-foreground">{preview.title}</h1>
            {#if preview.precis}<p
                class="mb-4 font-serif text-[length:var(--text-body)] leading-[1.6] text-warm-dim italic"
              >
                {preview.precis}
              </p>{/if}
          </header>
          <LoadingState inline label="Opening article…" />
        </article>
      {:else if documentQuery.error instanceof NotFound}
        <ErrorState message="Document not found." />
      {:else if documentQuery.error instanceof Forbidden}
        <ErrorState message="You don’t have access to this document." />
      {:else if document && body !== null && (docThreads || !readerVault)}
        <ArticleView
          {document}
          scope={readerScope}
          {promotionAction}
          {body}
          archived={documentQuery.data?.archived ?? false}
          supersededBy={documentQuery.data?.superseded_by ?? null}
          onSupersessorClick={(slug) => void goto(vaultHref(`/doc/wiki/${slug}.md`, readerVault))}
          related={articleLinks.data?.related ?? []}
          {articleLink}
          onLinkClick={card.onLinkClick}
          panelDocked={!!card.selectedCard}
          {lookup}
          threads={docThreads?.threads}
          jumpableThreads={docThreads?.jumpable}
          expandedThreads={docThreads?.expanded}
          onToggleThread={docThreads?.toggleExpanded}
          onThreadJump={docThreads?.jumpTo}
          documentId={document.id}
          onSelection={(info) => {
            if (docThreads) popover = info;
          }}
          onBtwDismiss={docThreads?.dismissEmpty}
        />
      {:else if documentQuery.error}
        <ErrorState
          message="Couldn’t open this document."
          onRetry={() => void documentQuery.refetch()}
        />
      {/if}

      {#if popover}
        <SelectionPopover
          info={popover}
          onDismiss={() => (popover = null)}
          onBtw={startBtw}
          onSuggest={suggestionMode ? startSuggestion : undefined}
        />
      {/if}
    </ArticleChrome>
  </PanelHost>
{/if}
