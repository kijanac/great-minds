<script lang="ts">
  import { stripPassageMarkers } from "@great-minds/domain";

  import { assignBlockRefIds } from "#lib/block-refs.ts";
  import FootnoteNotes from "#lib/components/footnote-notes.svelte";
  import HastNodeView from "#lib/components/hast-node.svelte";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import { parseMarkdown } from "#lib/markdown.ts";

  let {
    source,
    variant = "article",
    stripBlockRefs = false,
    resolveBlockRefs = false,
    headingIds,
    onLinkClick,
    marginFootnotes = false,
    panelDocked = false,
  }: {
    source: string;
    variant?: "panel" | "article" | "answer" | "btw";
    stripBlockRefs?: boolean;
    resolveBlockRefs?: boolean;
    headingIds?: Readonly<Record<string, string>>;
    onLinkClick?: MarkdownLinkClick;
    marginFootnotes?: boolean;
    panelDocked?: boolean;
  } = $props();

  const displaySource = $derived(stripBlockRefs ? stripPassageMarkers(source) : source);
  const tree = $derived.by(() => {
    const rendered = parseMarkdown(displaySource);
    if ((stripBlockRefs && resolveBlockRefs) || headingIds)
      assignBlockRefIds(rendered, source, headingIds);
    return rendered;
  });
  const footnoteRoots = $derived([tree]);
</script>

<FootnoteNotes
  roots={footnoteRoots}
  idPrefix="fn-margin"
  {marginFootnotes}
  {panelDocked}
  resetKey={displaySource}
  {onLinkClick}
>
  {#snippet children({
    footnoteMode,
    footnoteDefinitions,
    activeFootnote,
    onFootnoteHover,
    onFootnoteOpen,
  })}
    <HastNodeView
      node={tree}
      {variant}
      {onLinkClick}
      {footnoteMode}
      {footnoteDefinitions}
      {activeFootnote}
      {onFootnoteHover}
      {onFootnoteOpen}
    />
  {/snippet}
</FootnoteNotes>
