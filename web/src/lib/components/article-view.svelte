<script lang="ts">
  import type { Uuid } from "@great-minds/domain";

  import type { Article, DocumentScope, LinkItem } from "#lib/api/doc.ts";
  import AnswerBlock from "#lib/components/answer-block.svelte";
  import DocHeader from "#lib/components/doc-header.svelte";
  import FurtherReading from "#lib/components/further-reading.svelte";
  import PassageLink from "#lib/components/passage-link.svelte";
  import type { Conversation } from "#lib/conversation.svelte.ts";
  import type { ArticleLink } from "#lib/hooks/use-document.svelte.ts";
  import type { DocumentLookup } from "#lib/hooks/use-document-titles.svelte.ts";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import type { ReferencePromotionAction, SelectionInfo } from "#lib/types.ts";

  let {
    document,
    scope,
    promotionAction = null,
    body,
    archived = false,
    supersededBy = null,
    onSupersessorClick,
    related = [],
    articleLink,
    onLinkClick,
    lookup,
    panelDocked = false,
    threads = [],
    jumpableThreads = null,
    expandedThreads = null,
    onToggleThread,
    onThreadJump,
    documentId,
    onSelection,
    onBtwDismiss,
  }: {
    document: Article;
    scope: DocumentScope;
    promotionAction?: ReferencePromotionAction | null;
    body: string;
    archived?: boolean;
    supersededBy?: string | null;
    onSupersessorClick?: (slug: string) => void;
    related?: readonly LinkItem[];
    articleLink: ArticleLink;
    onLinkClick?: MarkdownLinkClick;
    lookup?: DocumentLookup;
    panelDocked?: boolean;
    threads?: Conversation[];
    jumpableThreads?: Set<string> | null;
    expandedThreads?: Set<string> | null;
    onToggleThread?: (threadId: string) => void;
    onThreadJump?: (threadId: string) => void;
    documentId: Uuid;
    onSelection: (info: SelectionInfo) => void;
    onBtwDismiss?: (btwId: string) => void;
  } = $props();

  let article = $state<HTMLElement>();
</script>

<article
  bind:this={article}
  data-lean
  class="mx-auto max-w-[740px] px-4 pt-6 pb-20 select-text md:px-10"
>
  <PassageLink root={article} />
  <AnswerBlock
    text={body}
    documentTitle={document.kind === "reference" ? null : document.title}
    exchangeId={documentId}
    btws={threads}
    streaming={false}
    variant="article"
    blockRefs
    {lookup}
    {panelDocked}
    {onLinkClick}
    {onSelection}
    {onBtwDismiss}
    {expandedThreads}
    {onToggleThread}
  >
    {#snippet header(showTitle)}
      <DocHeader
        {document}
        {scope}
        {showTitle}
        {promotionAction}
        {archived}
        {supersededBy}
        {onSupersessorClick}
        {threads}
        {jumpableThreads}
        {onThreadJump}
      />
    {/snippet}
  </AnswerBlock>
  {#if !archived}
    <FurtherReading articles={related} {articleLink} />
  {/if}
</article>
