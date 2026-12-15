<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import type { Uuid } from "@great-minds/domain";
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
  import { arriveAt } from "#lib/passage-navigation.ts";
  import SelectionPopover from "#lib/components/selection-popover.svelte";
  import SuggestionForm, { type SuggestionPayload } from "#lib/components/suggestion-form.svelte";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import { useReferencePromotion } from "#lib/hooks/use-reference-promotion.svelte.ts";
  import { activeVault, useVaultDetail, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import {
    useArticleLinks,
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
    vaultId = null,
  }: {
    path?: string | null;
    sourceId?: Uuid | null;
    scope: DocumentScope;
    vaultId?: Uuid | null;
  } = $props();

  let popover = $state<SelectionInfo | null>(null);
  let suggestionTarget = $state<SelectionInfo | null>(null);
  const initialPath = untrack(() => path);
  const initialSourceId = untrack(() => sourceId);
  const readerScope = untrack(() => scope);
  const readerVault = untrack(() => vaultId ?? activeVault.id);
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
  const vaults = useVaults();
  const promotion = useReferencePromotion();
  const document = $derived(documentQuery.data?.article ?? null);
  const body = $derived(documentQuery.data?.body ?? null);
  const resolvedPath = $derived(document?.file_path ?? path ?? "");
  const label = $derived(displayTitle(resolvedPath, document?.title));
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
  const showHint = $derived(!onboardingHintSeen() && body !== null);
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

  const sourceTitle = useDocumentTitles(
    () => (readerScope === "vault" ? readerVault : null),
    () => card.selectedCard,
  );
  const panelQuery = usePanelContent(
    () => readerVault,
    () => card.selectedCard,
    readerScope,
  );

  let focusedThread: string | null = null;
  $effect(() => {
    const target = page.url.searchParams.get("thread");
    const threads = docThreads;
    if (!target || body === null || !threads || threads.loading || focusedThread === target) return;
    const thread = threads.threads.find((item) => item.sessionId === target);
    if (!thread) return;
    focusedThread = target;
    void tick().then(() => threads.jumpTo(thread.id));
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

    void tick().then(() => arriveAt(hash));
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
        onOpenPath={card.openPath}
        onLinkClick={card.onLinkClick}
      />
    {/if}
  {/snippet}

  <ArticleChrome
    {label}
    onHome={() => void goto("/")}
    onQuery={(question) =>
      void goto(
        vaultHref(
          `/?${new URLSearchParams({ q: question, origin: resolvedPath, origin_scope: readerScope })}`,
          readerScope === "vault" ? readerVault : activeVault.id,
        ),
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

    {#if documentQuery.isLoading}
      <div data-lean class="mx-auto max-w-[740px] space-y-4 px-4 pt-10 md:px-10">
        <Skeleton class="h-8 w-2/3 bg-ink-raised" />
        <Skeleton class="h-4 w-1/2 bg-ink-raised" />
        <Skeleton class="mt-10 h-4 w-full bg-ink-raised" />
        <Skeleton class="h-4 w-11/12 bg-ink-raised" />
        <Skeleton class="h-4 w-4/5 bg-ink-raised" />
      </div>
    {:else if document && body !== null && docThreads}
      <ArticleView
        {document}
        scope={readerScope}
        {promotionAction}
        {body}
        archived={documentQuery.data?.archived ?? false}
        supersededBy={documentQuery.data?.superseded_by ?? null}
        onSupersessorClick={(slug) => void goto(vaultHref(`/doc/wiki/${slug}.md`, readerVault))}
        related={articleLinks.data?.related ?? []}
        onRelatedClick={(filePath) => void goto(vaultHref(`/doc/${filePath}`, readerVault))}
        onLinkClick={card.onLinkClick}
        panelDocked={!!card.selectedCard}
        threads={docThreads.threads}
        jumpableThreads={docThreads.jumpable}
        expandedThreads={docThreads.expanded}
        onToggleThread={docThreads.toggleExpanded}
        onThreadJump={docThreads.jumpTo}
        documentId={document.id}
        onSelection={(info) => (popover = info)}
        onBtwDismiss={docThreads.dismissEmpty}
      />
    {:else}
      <div data-lean class="mx-auto max-w-[740px] px-4 pt-6 md:px-10 md:pt-10">
        <p class="text-[length:var(--text-body)] text-warm-faint">Document not found.</p>
      </div>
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
