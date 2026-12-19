<script lang="ts">
  import CornerUpLeft from "@lucide/svelte/icons/corner-up-left";
  import { citedPassage, stripPassageMarkers, type Citation, type Uuid } from "@great-minds/domain";
  import { MediaQuery } from "svelte/reactivity";
  import HastNodeView from "#lib/components/hast-node.svelte";
  import MarkdownView from "#lib/components/markdown-view.svelte";
  import ReadingNote from "#lib/components/reading-note.svelte";
  import type { Footnote } from "#lib/footnote-notes.ts";
  import { useCitedPassage } from "#lib/hooks/use-cited-passage.svelte.ts";
  import type { DocumentLookup } from "#lib/hooks/use-document-titles.svelte.ts";
  import type { MarkdownLinkClick } from "#lib/markdown-links.ts";
  import { displayTitle, sectionLabel } from "#lib/utils.ts";

  let {
    root,
    streaming,
    notes,
    citations,
    article,
    marginAllowed,
    readOnly,
    vaultId,
    lookup,
    onLinkClick,
    onCitation,
  }: {
    root: HTMLElement | null;
    streaming: boolean;
    notes: readonly Footnote[];
    citations: readonly Citation[];
    article: boolean;
    marginAllowed: boolean;
    readOnly: boolean;
    vaultId: Uuid | null;
    lookup?: DocumentLookup;
    onLinkClick?: MarkdownLinkClick;
    onCitation?: (citation: Citation) => void;
  } = $props();

  type Preview = { anchor: HTMLElement } & (
    | { note: Footnote }
    | { citation: Citation; hrefs: string[]; label?: string }
  );
  const desktop = new MediaQuery("(min-width: 1200px) and (not (any-pointer:coarse))");
  const margin = $derived(marginAllowed && desktop.current);
  let preview = $state.raw<Preview | null>(null);
  let restoring = false;
  const passage = useCitedPassage(
    () => vaultId,
    () => (preview && "citation" in preview ? preview.citation : null),
  );
  const title = (citation: Citation) => displayTitle(citation.path, lookup?.(citation.path)?.title);
  const author = (note: Footnote) => note.source && lookup?.(note.source.path)?.author?.trim();

  function resolve(event: Event): Preview | null {
    const anchor =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>(
            "[data-footnote-ref],a[data-citation],[data-citation-ref]",
          )
        : null;
    if (
      !anchor ||
      anchor.closest("[data-note-body]") !== root ||
      anchor.closest("[data-footnotes],[data-popover-trigger]")
    )
      return null;
    if (anchor.hasAttribute("data-footnote-ref")) {
      const note = notes[Number(anchor.textContent) - 1];
      return note ? { anchor, note } : null;
    }
    const n = Number(anchor.dataset.citation ?? anchor.dataset.citationRef);
    const citation = citations.find((item) => item.n === n);
    if (!citation || !onCitation) return null;
    const hrefs = anchor.dataset.hrefs?.split(" ") ?? [];
    const href = hrefs[0] ?? anchor.getAttribute("href") ?? citation.href;
    return { anchor, citation: { ...citation, href }, hrefs, label: anchor.dataset.label };
  }
  function focus(anchor: HTMLElement) {
    restoring = true;
    anchor.focus({ preventScroll: true });
    restoring = false;
  }
  function dismiss(restore = false) {
    if (restore && preview) focus(preview.anchor);
    preview = null;
  }
  const follow: MarkdownLinkClick = (link, event) => {
    dismiss();
    onLinkClick?.(link, event);
  };
  function open(citation: Citation) {
    dismiss();
    onCitation?.(citation);
  }
  function activate(event: MouseEvent) {
    const target = resolve(event);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if ("citation" in target && margin && !readOnly && target.hrefs.length < 2)
      return open(target.citation);
    if ("note" in target && margin && target.note.source && !readOnly && onLinkClick)
      return follow(target.note.source.link, event);
    if (!margin && preview?.anchor === target.anchor) return dismiss();
    preview = target;
  }
  function peek(event: Event) {
    if (!margin || restoring) return;
    const target = resolve(event);
    if (target && preview?.anchor !== target.anchor) preview = target;
  }
  $effect(() => {
    const body = root;
    if (!body) return;
    body.addEventListener("mouseover", peek);
    body.addEventListener("focusin", peek);
    body.addEventListener("click", activate);
    return () => {
      body.removeEventListener("mouseover", peek);
      body.removeEventListener("focusin", peek);
      body.removeEventListener("click", activate);
    };
  });
  $effect(() => {
    const current = preview;
    if (
      current &&
      ("note" in current
        ? notes[current.note.n - 1] !== current.note
        : !citations.some((c) => c.path === current.citation.path))
    )
      dismiss();
  });
  function jump(number: number, occurrence?: number) {
    const note = notes[number - 1];
    const id = note?.returns[occurrence ?? 0];
    const anchor = id && root?.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
    if (!note || !anchor) return;
    if (occurrence !== undefined) {
      dismiss();
      anchor.scrollIntoView({ block: "center" });
      focus(anchor);
      return;
    }
    if (margin) anchor.scrollIntoView({ block: "nearest" });
    preview = { anchor, note };
  }
</script>

{#snippet content(note: Footnote)}
  {#if note.source}“{note.source.quote}”{:else}<HastNodeView
      node={note.content}
      variant="panel"
      onLinkClick={follow}
      compactNotes={notes}
    />{/if}
{/snippet}

{#if article && notes.length}
  <details class="group mt-10 border-y border-ink-border text-(--note-accent)">
    <summary
      id="footnote-label"
      class="flex min-h-14 cursor-pointer list-none items-center gap-2.5 text-[19px] italic [&::-webkit-details-marker]:hidden"
      >Notes <span class="font-mono text-[11px] text-warm-ghost not-italic">{notes.length}</span
      ><span aria-hidden="true" class="ml-auto font-mono not-italic group-open:hidden">+</span><span
        aria-hidden="true"
        class="ml-auto hidden font-mono not-italic group-open:block">−</span
      ></summary
    >
    <ol>
      {#each notes as note (note.n)}
        <li
          id={note.id}
          class="grid grid-cols-[44px_minmax(0,1fr)] items-start gap-1 border-t border-ink-border py-4 text-[14px] leading-[1.65] wrap-anywhere"
        >
          <div>
            {#each note.returns as ref, index (ref)}
              <button
                type="button"
                class="flex size-11 flex-col items-center justify-center gap-1 hover:bg-gold/5"
                aria-label={`Return to passage ${note.n}${note.returns.length > 1 ? `, reference ${index + 1}` : ""}`}
                onclick={() => jump(note.n, index)}
              >
                {#if !index}<span class="text-[21px] leading-none italic">{note.n}</span>{/if}
                <span class="flex items-center gap-1 font-mono text-[10px]"
                  ><CornerUpLeft size={16} strokeWidth={1.5} />{note.returns.length > 1
                    ? index + 1
                    : ""}</span
                >
              </button>
            {/each}
          </div>
          <div>
            {#if note.source}
              {@const source = note.source}
              {@const name = author(note)}
              {#snippet credit()}{#if name}{name},{" "}{/if}<em>{source.title}</em>{source.date
                  ? ` (${source.date})`
                  : ""}{/snippet}
              {#if !readOnly && onLinkClick}<a
                  class="hover:underline underline-offset-4"
                  href={source.link.href}
                  onclick={(event) => follow(source.link, event)}>{@render credit()}</a
                >{:else}{@render credit()}{/if}
            {/if}
            <div class="text-(--note-ink) not-only:mt-1.5">{@render content(note)}</div>
          </div>
        </li>
      {/each}
    </ol>
  </details>
{/if}

{#if !streaming && citations.length && onCitation}
  <details class="mt-6 group">
    <summary
      class="cursor-pointer list-none font-mono text-[10px] tracking-[0.14em] text-gold-muted uppercase marker:hidden [&::-webkit-details-marker]:hidden"
    >
      {citations.length}
      {citations.length === 1 ? "source" : "sources"}
    </summary>
    <ol class="mt-2.5 space-y-1.5">
      {#each citations as citation (citation.n)}
        <li>
          <button
            type="button"
            onclick={() => open(citation)}
            class="grid w-full grid-cols-[18px_1fr] gap-x-1.5 text-left font-serif text-[length:var(--text-caption)] leading-[1.55] text-warm-faint hover:text-warm-dim"
          >
            <span class="pt-0.5 font-mono text-[10px] text-gold">{citation.n}</span><span
              class="[overflow-wrap:anywhere]">{title(citation)}</span
            >
          </button>
        </li>
      {/each}
    </ol>
  </details>
{/if}

{#if preview}
  {@const target = preview}
  {#if "note" in target}
    {@const note = target.note}
    {@const source = note.source}
    <ReadingNote
      {margin}
      anchor={target.anchor}
      number={note.n}
      count={notes.length}
      byline={source ? author(note) : "Note"}
      detail={source?.date}
      title={source?.title}
      action={source && !readOnly && onLinkClick
        ? { label: "Open source", open: (event) => follow(source.link, event) }
        : undefined}
      onStep={jump}
      onDismiss={dismiss}
    >
      {@render content(note)}
    </ReadingNote>
  {:else}
    {@const citation = target.citation}
    {@const metadata = lookup?.(citation.path)}
    {@const section = citedPassage(citation.href)}
    {@const wiki = citation.kind === "article"}
    <ReadingNote
      {margin}
      anchor={target.anchor}
      number={citation.n}
      passageHref={section === null ? undefined : citation.href}
      byline={wiki ? "A Great Minds synthesis" : metadata?.author}
      detail={section === null || target.hrefs.length > 1 ? undefined : sectionLabel(section)}
      title={metadata === null
        ? undefined
        : metadata?.title || target.label || displayTitle(citation.path)}
      action={vaultId
        ? { label: wiki ? "Open article" : "Open source", open: () => open(citation) }
        : undefined}
      onDismiss={dismiss}
    >
      {#snippet sections()}
        {#if target.hrefs.length > 1}
          <div class="ml-2 flex min-w-0 overflow-x-auto font-mono text-[12px] text-(--note-accent)">
            {#each target.hrefs as href}
              {@const index = citedPassage(href)}
              {#if index !== null}
                <button
                  type="button"
                  aria-pressed={href === citation.href}
                  class="min-h-11 min-w-11 shrink-0 px-1 underline-offset-4 aria-pressed:underline hover:underline"
                  onclick={() => (preview = { ...target, citation: { ...citation, href } })}
                  >{sectionLabel(index)}</button
                >
              {/if}
            {/each}
          </div>
        {/if}
      {/snippet}
      {#if metadata === null || passage.current === "loading"}
        <div
          role="status"
          aria-label="Loading preview"
          class="h-16 rounded-sm bg-ink-raised motion-safe:animate-[pulse-fade_1.6s_ease-in-out_infinite]"
        ></div>
      {:else if section === null}
        {metadata?.precis ?? ""}
      {:else if passage.current}
        <MarkdownView
          source={stripPassageMarkers(passage.current.body)}
          variant="panel"
          onLinkClick={follow}
        />
      {:else if vaultId}
        <p>Passage unavailable.</p>
      {/if}
    </ReadingNote>
  {/if}
{/if}
