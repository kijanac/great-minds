<script lang="ts">
  import { page } from "$app/state";
  import { createQuery, skipToken } from "@tanstack/svelte-query";

  import { resolveShare } from "#lib/api/shares.ts";
  import AnswerBlock from "#lib/components/answer-block.svelte";
  import SessionTurn from "#lib/components/session-turn.svelte";
  import { newUuid } from "@great-minds/client";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import type { ThreadLike } from "#lib/types.ts";

  const token = $derived(page.params.token);

  const query = createQuery(() => ({
    queryKey: ["public", "share", token],
    queryFn: token ? () => resolveShare(token) : skipToken,
  }));

  const share = $derived(query.data?.status === "ok" ? query.data.share : null);
  const firstTurn = $derived(share?.subject_kind === "session" ? share.turns[0] : undefined);
  const title = $derived(share?.title ?? "Shared reference");
  const createdLabel = $derived(
    share?.created_at.toLocaleDateString("en-US", { dateStyle: "medium" }),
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
            ...exchange,
            sources: [],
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
    <header class={firstTurn ? "mb-4" : "mb-10"}>
      {#if firstTurn?.note || firstTurn?.query !== title}
        <h1 class="text-[length:var(--text-title)] font-bold text-foreground">{title}</h1>
      {/if}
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
    {#if share.subject_kind === "session"}
      {#each share.turns as exchange, index (exchange.anchor)}
        {#if exchange.note && !share.turns[index - 1]?.note}
          <h2 id={share.notes_anchor ?? undefined} class="mt-14 text-warm">Attached notes</h2>
        {/if}
        <SessionTurn
          {exchange}
          id={exchange.anchor}
          level={index === 0 && exchange.query === title ? 1 : 2}
          compact={exchange.note ? { headingIds: exchange.heading_ids, onLinkClick } : undefined}
        >
          {#snippet body(text)}
            <AnswerBlock {text} headingIds={exchange.heading_ids} readOnly {onLinkClick} />
          {/snippet}
        </SessionTurn>
      {/each}
      {#if share.requires_vault}
        <p class="mt-4 text-warm-faint">
          Links to Great Minds require access to the original vault.
        </p>
      {/if}
    {:else}
      <AnswerBlock
        text={share.markdown}
        btws={threads}
        variant="article"
        blockRefs
        marginFootnotes={false}
        readOnly
        {onLinkClick}
      />
    {/if}
  </article>
{/if}
