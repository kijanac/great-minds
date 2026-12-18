<script lang="ts">
  import { stripPassageMarkers } from "@great-minds/domain";

  import { assignBlockRefIds } from "#lib/block-refs.ts";
  import { footnotes } from "#lib/footnote-notes.ts";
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
  }: {
    source: string;
    variant?: "panel" | "article" | "answer" | "btw";
    stripBlockRefs?: boolean;
    resolveBlockRefs?: boolean;
    headingIds?: Readonly<Record<string, string>>;
    onLinkClick?: MarkdownLinkClick;
  } = $props();

  const displaySource = $derived(stripBlockRefs ? stripPassageMarkers(source) : source);
  const tree = $derived.by(() => {
    const rendered = parseMarkdown(displaySource);
    if ((stripBlockRefs && resolveBlockRefs) || headingIds)
      assignBlockRefIds(rendered, source, headingIds);
    return rendered;
  });
</script>

<div class="relative">
  <HastNodeView node={tree} {variant} {onLinkClick} compactNotes={footnotes(tree)} />
</div>
