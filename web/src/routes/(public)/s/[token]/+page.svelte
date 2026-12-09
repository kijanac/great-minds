<script lang="ts">
  import { page } from "$app/state";
  import { createQuery, skipToken } from "@tanstack/svelte-query";

  import { resolveShare } from "#lib/api/shares.ts";
  import AnswerBlock from "#lib/components/answer-block.svelte";
  import ResearchTrace from "#lib/components/research-trace.svelte";
  import { newUuid } from "@great-minds/client";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import type { ThreadLike } from "#lib/types.ts";

  const token = $derived(page.params.token);
  const shareExchangeId = newUuid();

  const query = createQuery(() => ({
    queryKey: ["public", "share", token],
    queryFn: token ? () => resolveShare(token) : skipToken,
  }));

  const share = $derived(query.data?.status === "ok" ? query.data.share : null);
  const traces = $derived(
    share?.subject_kind === "session" && share.research_traces
      ? new Map(share.research_traces.map((trace) => [trace.heading_index, trace]))
      : null,
  );
  const title = $derived(
    share?.title ??
      (share?.subject_kind === "session" ? "Shared conversation" : "Shared reference"),
  );
  const createdLabel = $derived(
    share
      ? share.created_at.toLocaleDateString("en-US", {
          month: "short",
          day: "numeric",
          year: "numeric",
        })
      : "",
  );
  // Read-only annotation threads (same anchors + collapsed panels as the
  // reader, no reply box / open-session affordance).
  const threads = $derived<ThreadLike[]>(
    share?.subject_kind === "reference"
      ? share.annotations.map((annotation, index) => ({
          id: `ann:${index}`,
          sessionId: null,
          draft: false,
          passage: annotation.passage,
          exchanges: annotation.exchanges.map((exchange) => ({
            id: newUuid(),
            query: exchange.query,
            sources: [],
            answer: exchange.answer,
            citations: [],
            btws: [],
            status: "completed",
            version: null,
          })),
          createdAt: annotation.created_at,
        }))
      : [],
  );

  // The share page is read-only: keep external links working but swallow
  // internal (app) navigations such as wiki/ and raw/ citations.
  const onLinkClick: MarkdownLinkClick = (link, event) => {
    if (link.kind !== "web" && link.kind !== "fragment") event.preventDefault();
  };
</script>

<svelte:head>
  <meta name="robots" content="noindex" />
  <title>{share ? title : "Shared link"}</title>
</svelte:head>

{#if query.isLoading}
  <div class="flex min-h-dvh items-center justify-center px-4">
    <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
      loading…
    </p>
  </div>
{:else if query.isError || query.data?.status === "gone"}
  <div class="flex min-h-dvh flex-col items-center justify-center gap-2 px-4 text-center">
    <p class="font-serif text-[length:var(--text-body)] text-warm-dim">
      This link is no longer available.
    </p>
  </div>
{:else if share}
  <article class="mx-auto max-w-[740px] px-4 pt-6 pb-20 select-text md:px-10 md:pt-10">
    <header class="mb-10">
      <h1 class="text-[length:var(--text-title)] font-bold text-foreground">
        {title}
      </h1>
      <p class="mt-3 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-faint">
        {createdLabel}
      </p>
      {#if share.subject_kind === "reference" && share.origin}
        <p
          class="mt-2 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-faint"
        >
          from {share.origin}
        </p>
      {/if}
      {#if share.subject_kind === "reference" && (share.author || share.published)}
        <p
          class="mt-2 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-faint"
        >
          {[share.author !== null ? `by ${share.author}` : null, share.published]
            .filter((part): part is string => part !== null)
            .join(" · ")}
        </p>
      {/if}
    </header>
    {#snippet showResearch(headingIndex: number)}
      {@const trace = traces?.get(headingIndex)}
      {#if trace}<ResearchTrace {trace} />{/if}
    {/snippet}
    <AnswerBlock
      text={share.markdown}
      exchangeId={shareExchangeId}
      btws={threads}
      streaming={false}
      afterHeading={traces ? showResearch : undefined}
      variant="article"
      blockRefs
      marginFootnotes={false}
      readOnly
      {onLinkClick}
    />
  </article>
{/if}

<style>
  :global(html):has(article) {
    overflow-y: auto;
  }
</style>
