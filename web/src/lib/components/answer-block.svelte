<script lang="ts">
  import { stripPassageMarkers, type Uuid } from "@great-minds/domain";
  import { tick, untrack, type Snippet } from "svelte";
  import { SvelteMap } from "svelte/reactivity";

  import { capturePassage, rangeFromOffsets } from "#lib/anchor.ts";
  import { placeAnchors, type Placement, type ThreadAnchor } from "#lib/anchor-marks.ts";
  import { assignBlockRefIds } from "#lib/block-refs.ts";
  import ReadingNotes from "#lib/components/reading-notes.svelte";
  import BtwThread from "#lib/components/btw-thread.svelte";
  import { numberCitations, type Citation } from "#lib/citations.ts";
  import { footnotes, type Footnote } from "#lib/footnote-notes.ts";
  import type { DocumentLookup } from "#lib/hooks/use-document-titles.svelte.ts";
  import Gathering from "#lib/components/gathering.svelte";
  import HastNodeView from "#lib/components/hast-node.svelte";
  import { clearAnchorHighlights, setAnchorHighlights } from "#lib/highlight.ts";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import { parseMarkdown } from "#lib/markdown.ts";
  import { hastText, type HastNode } from "#lib/markdown-plugins.ts";
  import { passageMark } from "#lib/passage-navigation.ts";
  import { selectionExcerpt } from "#lib/selection-passage.ts";
  import { splitStreamingMarkdown } from "#lib/streaming-markdown.ts";
  import type { SelectionInfo, ThreadLike } from "#lib/types.ts";
  import type { Paragraph, typeset } from "#lib/typeset.ts";

  let {
    text,
    documentTitle = null,
    header,
    exchangeId,
    btws = [],
    streaming = false,
    panelDocked = false,
    onSelection,
    onBtwDismiss,
    onLinkClick,
    variant = "answer",
    marginFootnotes = true,
    blockRefs = false,
    headingIds,
    readOnly = false,
    expandedThreads = null,
    onToggleThread,
    onCitation,
    citationVault = null,
    lookup,
    citations = [],
  }: {
    text: string;
    citations?: readonly Citation[];
    documentTitle?: string | null;
    header?: Snippet<[showTitle: boolean]>;
    exchangeId?: Uuid;
    btws?: ThreadLike[];
    streaming?: boolean;
    panelDocked?: boolean;
    onSelection?: (info: SelectionInfo) => void;
    onBtwDismiss?: (btwId: string) => void;
    onLinkClick?: MarkdownLinkClick;
    variant?: "answer" | "article" | "btw";
    marginFootnotes?: boolean;
    blockRefs?: boolean;
    headingIds?: Readonly<Record<string, string>>;
    readOnly?: boolean;
    // When provided, thread expansion is controlled externally (reader chip /
    // DocThreads); otherwise AnswerBlock owns a local expansion map.
    expandedThreads?: Set<string> | null;
    onToggleThread?: (btwId: string) => void;
    onCitation?: (citation: Citation) => void;
    citationVault?: Uuid | null;
    lookup?: DocumentLookup;
  } = $props();

  let root: HTMLDivElement | null = $state(null);
  let localExpanded = $state<Record<string, boolean>>({});
  const displayText = $derived(blockRefs ? stripPassageMarkers(text) : text);
  const split = $derived(streaming ? splitStreamingMarkdown(displayText) : null);
  const stableSource = $derived(split?.stable ?? "");
  const tailSource = $derived(split?.tail ?? "");

  const threadAnchors = $derived.by<ThreadAnchor[]>(() =>
    btws.flatMap((btw) =>
      btw.passage === null ? [] : [{ threadId: btw.id, passage: btw.passage, mark: !btw.draft }],
    ),
  );
  // `stableTree` only depends on the stable prefix string. During token
  // streaming Svelte does not invalidate it until a complete block lands.
  // Settled trees carry marks; the streaming tail tree is never marked.
  const stableParsed = $derived.by(() =>
    stableSource
      ? parseSettled(stableSource)
      : { tree: emptyRoot(), placed: new Map<string, Placement>() },
  );
  const stableTree = $derived(stableParsed.tree);
  const tailTree = $derived.by(() => {
    if (!streaming || !tailSource) return emptyRoot();
    const tree = parseAnswer(tailSource);
    for (const node of tree.children ?? []) {
      const start = node.position?.start;
      if (start?.offset != null) start.offset += stableSource.length;
    }
    return tree;
  });
  const fullParsed = $derived.by(() =>
    streaming
      ? { tree: emptyRoot(), placed: new Map<string, Placement>() }
      : parseSettled(displayText),
  );
  const fullTree = $derived(fullParsed.tree);
  const layouts = new SvelteMap<HastNode, Paragraph>();
  const streamed = untrack(() => streaming);
  let setter = $state.raw<ReturnType<typeof typeset>>();
  $effect(() => {
    const element = root;
    if (
      !element ||
      !document.fonts ||
      typeof ResizeObserver === "undefined" ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    let active = true;
    void Promise.all([import("#lib/typeset.ts"), document.fonts.ready]).then(
      ([module]) => {
        if (active) setter = module.typeset(element, layouts, streamed);
      },
      () => undefined,
    );
    return () => {
      active = false;
      setter?.destroy();
      setter = undefined;
    };
  });
  $effect(() => {
    const tree = streaming ? stableTree : fullTree;
    const tail = streaming ? tailTree : null;
    const current = setter;
    untrack(() => current?.update(tree, tail));
  });
  const leadingTitle = $derived.by(() => {
    const first = fullTree.children?.[0];
    return (
      !!documentTitle &&
      first?.tagName === "h1" &&
      hastText(first).replace(/\s+/g, " ").trim() === documentTitle.replace(/\s+/g, " ").trim()
    );
  });
  const placed = $derived(streaming ? stableParsed.placed : fullParsed.placed);
  // Only anchored threads (quote present) render in the body; doc-initiated
  // conversations surface through the doc-header chip instead.
  const bodyThreads = $derived(btws.filter((btw) => btw.passage !== null));
  const threadsAt = $derived.by(() => {
    const byBlock = new Map<number, ThreadLike[]>();
    for (const btw of bodyThreads) {
      const offset = placed.get(btw.id)?.offset;
      if (offset === undefined) continue;
      const threads = byBlock.get(offset);
      if (threads) threads.push(btw);
      else byBlock.set(offset, [btw]);
    }
    return byBlock;
  });
  const notes = $derived(footnotes(fullTree));
  const stableNotes = $derived(footnotes(stableTree));
  const tailNotes = $derived(footnotes(tailTree));

  const isOpen = (btwId: string): boolean =>
    expandedThreads ? expandedThreads.has(btwId) : (localExpanded[btwId] ?? false);

  const toggleThread = (btwId: string, keyboard = false): void => {
    const closing = isOpen(btwId);
    if (expandedThreads) {
      onToggleThread?.(btwId);
    } else {
      localExpanded = {
        ...localExpanded,
        [btwId]: !closing,
      };
    }
    void tick().then(() => {
      if (closing) {
        const trigger = root && passageMark(btwId, root);
        trigger?.focus({ preventScroll: true });
      } else if (keyboard) {
        const thread = root?.querySelector<HTMLElement>(`[data-btw-id="${CSS.escape(btwId)}"]`);
        const control =
          thread?.querySelector<HTMLElement>("textarea:not(:disabled)") ??
          thread?.querySelector<HTMLElement>("a, button");
        control?.focus({ preventScroll: true });
        control?.scrollIntoView({ block: "nearest" });
      }
    });
  };

  // Locally-managed threads (session BTWs, share page) open on arrival unless
  // read-only; reader threads are controlled by DocThreads instead.
  $effect(() => {
    if (expandedThreads) return;
    let changed = false;
    const next = { ...localExpanded };
    for (const btw of btws) {
      if (btw.id in next) continue;
      next[btw.id] = !readOnly;
      changed = true;
    }
    if (changed) localExpanded = next;
  });

  $effect(() => {
    const currentRoot = root;
    const currentBtws = bodyThreads.filter((btw) => btw.draft);
    const currentPlaced = placed;
    for (const btw of currentBtws) {
      const place = currentPlaced.get(btw.id);
      if (!place) continue;
      const block = fullTree.children?.find(
        (node) => node.position?.start?.offset === place.offset,
      );
      if (block) void layouts.get(block);
    }
    const id = exchangeId;
    if (!currentRoot || !id) return;

    let cancelled = false;
    void tick().then(() => {
      if (cancelled) return;
      const ranges: Range[] = [];
      for (const btw of currentBtws) {
        // The painted path is transient decoration for in-flight drafts only;
        // persisted anchors are real <mark> elements in the settled tree.
        const place = currentPlaced.get(btw.id);
        if (!place) continue;
        const block = currentRoot.querySelector<HTMLElement>(
          `[data-block-offset="${place.offset}"]`,
        );
        const range = block ? rangeFromOffsets(block, place.start, place.end) : null;
        if (range) ranges.push(range);
      }
      setAnchorHighlights(id, ranges);
    });
    return () => {
      cancelled = true;
      clearAnchorHighlights(id);
    };
  });

  $effect(() => {
    void (streaming ? stableTree : fullTree);
    const currentRoot = root;
    const states = bodyThreads.map((btw) => ({
      id: btw.id,
      open: isOpen(btw.id),
    }));
    void tick().then(() => {
      for (const state of states) {
        const trigger = currentRoot?.querySelector(
          `mark[data-thread-id="${CSS.escape(state.id)}"][role="button"]`,
        );
        trigger?.setAttribute("aria-expanded", String(state.open));
      }
    });
  });

  function parseSettled(source: string): { tree: HastNode; placed: Map<string, Placement> } {
    const tree = parseAnswer(source);
    return { tree, placed: placeAnchors(tree, threadAnchors) };
  }

  // Delegated click on the rendered body: a <mark data-thread-id> toggles its
  // thread's inline card. Selection wins — a mouseup that left a non-collapsed
  // selection is a selection, never a click-open.
  function handleBodyClick(event: MouseEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const mark = target.closest("mark[data-thread-id]");
    if (!mark) return;
    // A link inside a mark keeps its universal meaning: navigation wins,
    // the mark's non-link text is the toggle surface.
    const link = target.closest("a");
    if (link && mark.contains(link)) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount > 0) return;
    const threadId = mark.getAttribute("data-thread-id");
    if (!threadId) return;
    toggleThread(threadId);
  }

  function handleBodyKeydown(event: KeyboardEvent): void {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches('mark[data-thread-id][role="button"]'))
      return;
    const threadId = target.getAttribute("data-thread-id");
    if (!threadId) return;
    event.preventDefault();
    toggleThread(threadId, true);
  }

  // Hover highlights every segment of the hovered thread: a quote crossing
  // inline elements is split into sibling marks, and CSS :hover would only
  // tint the segment under the cursor.
  function setThreadHot(threadId: string, hot: boolean): void {
    if (!root) return;
    for (const segment of root.querySelectorAll(`mark[data-thread-id="${CSS.escape(threadId)}"]`)) {
      segment.classList.toggle("btw-anchor-hot", hot);
    }
  }

  function handleBodyHover(event: MouseEvent, hot: boolean): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const mark = target.closest("mark[data-thread-id]");
    if (!mark) return;
    const related = event.relatedTarget;
    if (related instanceof Element && related.closest("mark[data-thread-id]") === mark) {
      return;
    }
    const threadId = mark.getAttribute("data-thread-id");
    if (threadId) setThreadHot(threadId, hot);
  }

  $effect(() => {
    const currentRoot = root;
    if (!currentRoot) return;
    const over = (event: MouseEvent) => handleBodyHover(event, true);
    const out = (event: MouseEvent) => handleBodyHover(event, false);
    currentRoot.addEventListener("click", handleBodyClick);
    currentRoot.addEventListener("keydown", handleBodyKeydown);
    currentRoot.addEventListener("mouseover", over);
    currentRoot.addEventListener("mouseout", out);
    return () => {
      currentRoot.removeEventListener("click", handleBodyClick);
      currentRoot.removeEventListener("keydown", handleBodyKeydown);
      currentRoot.removeEventListener("mouseover", over);
      currentRoot.removeEventListener("mouseout", out);
    };
  });

  function emptyRoot(): HastNode {
    return { type: "root", children: [] };
  }

  function blockKey(node: HastNode, index: number): string {
    return node.position?.start?.offset == null
      ? `fallback:${index}`
      : `offset:${node.position.start.offset}`;
  }

  function parseAnswer(source: string): HastNode {
    const tree = parseMarkdown(source);
    if (blockRefs || headingIds) assignBlockRefIds(tree, text, headingIds);
    return onCitation ? numberCitations(tree, citations) : tree;
  }

  function handleSelect(event: MouseEvent): void {
    event.stopPropagation();
    showSelection(event.currentTarget as HTMLElement);
  }

  function handleKeyboardSelection(event: KeyboardEvent): void {
    if (event.key !== "Shift" && !(event.shiftKey && /^(Arrow|Home|End)/.test(event.key))) return;
    const selection = window.getSelection();
    const node = selection?.rangeCount ? selection.getRangeAt(0).commonAncestorContainer : null;
    const element = node instanceof Element ? node : node?.parentElement;
    const block = element?.closest<HTMLElement>("[data-block-offset]");
    if (!block || !root?.contains(block)) return;
    showSelection(block);
  }

  function showSelection(element: HTMLElement): void {
    if (streaming || !onSelection || !exchangeId) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!element.contains(range.commonAncestorContainer)) return;
    const passage = capturePassage(range, element);
    if (!passage.quote) return;
    const lines = Array.from(range.getClientRects()).filter((rect) => rect.width && rect.height);
    function lineAt(edge: DOMRect) {
      const middle = (edge.top + edge.bottom) / 2;
      const row = lines.filter((rect) => rect.top <= middle && middle <= rect.bottom);
      const left = Math.min(...row.map((rect) => rect.left));
      const right = Math.max(...row.map((rect) => rect.right));
      return new DOMRect(left, edge.top, right - left, edge.height);
    }
    onSelection({
      passage,
      excerpt: selectionExcerpt(range),
      first: lines.length ? lineAt(lines[0]) : range.getBoundingClientRect(),
      last: lines.length ? lineAt(lines.at(-1)!) : range.getBoundingClientRect(),
      exchangeId,
    });
  }
</script>

<svelte:window onkeyup={handleKeyboardSelection} />

<div class="relative">
  <div
    bind:this={root}
    data-note-body
    class={leadingTitle
      ? "select-text [&>h1:first-child]:mb-3 [&>h1:first-child]:editorial-title"
      : "select-text answer-prose"}
  >
    {#snippet blockNode(node: HastNode, compactNotes?: readonly Footnote[])}
      <HastNodeView
        {node}
        {variant}
        blockOffset={node.position?.start?.offset}
        layout={node.tagName === "p" ? layouts.get(node) : undefined}
        onBlockMouseUp={handleSelect}
        {onLinkClick}
        {compactNotes}
      />
    {/snippet}
    {#if !leadingTitle}{@render header?.(true)}{/if}
    {#if streaming}
      {#each stableTree.children ?? [] as node, index (blockKey(node, index))}
        {@render blockNode(node, stableNotes)}
      {/each}
      {#each tailTree.children ?? [] as node, index (blockKey(node, index))}
        {@render blockNode(node, tailNotes)}
      {/each}
    {:else}
      {#each fullTree.children ?? [] as node, index (blockKey(node, index))}
        {@const offset = node.position?.start?.offset}
        {#if variant === "article" && notes.length && node.properties?.dataFootnotes != null}
          <section hidden data-footnotes></section>
        {:else}
          {@render blockNode(node)}
        {/if}
        {#if index === 0 && leadingTitle}{@render header?.(false)}{/if}
        {#if offset != null}
          {#each threadsAt.get(offset) ?? [] as btw (btw.id)}
            <BtwThread
              {btw}
              open={isOpen(btw.id)}
              onOpenChange={() => toggleThread(btw.id)}
              hideWhenClosed={!btw.draft}
              {readOnly}
              {lookup}
              onDismiss={onBtwDismiss}
            />
          {/each}
        {/if}
      {/each}
    {/if}

    {#if streaming}
      <span
        class="ml-px inline-block h-[13px] w-0.5 animate-[blink_1s_step-end_infinite] bg-gold align-middle"
      ></span>
    {/if}
  </div>
  {#if notes.length || (onCitation && citations.length)}
    <ReadingNotes
      {root}
      {streaming}
      {notes}
      {citations}
      {lookup}
      {onCitation}
      {onLinkClick}
      vaultId={citationVault}
      article={variant === "article"}
      marginAllowed={marginFootnotes && !panelDocked}
      {readOnly}
    />
  {/if}
  {#if variant === "article" && !streaming && displayText}
    <Gathering class="mt-9 size-[30px]" />
  {/if}
</div>
