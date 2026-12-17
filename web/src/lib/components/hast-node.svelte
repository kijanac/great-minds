<script lang="ts">
  import * as Popover from "#lib/components/ui/popover/index.ts";
  import type { FootnoteDefinitions } from "#lib/footnote-notes.ts";
  import { linkDestination, webHref, type MarkdownLinkClick } from "#lib/markdown-links.ts";
  import type { HastNode } from "#lib/markdown-plugins.ts";
  import type { Paragraph } from "#lib/typeset.ts";
  import { cn, sectionLabel } from "#lib/utils.ts";
  import { citedPassage } from "@great-minds/domain";
  import HastNodeView from "./hast-node.svelte";

  type Variant = "panel" | "article" | "answer" | "btw";

  let {
    node,
    variant,
    onLinkClick,
    blockOffset,
    layout,
    onBlockMouseUp,
    topLevel = false,
    footnoteMode = "popover",
    activeFootnote = null,
    footnoteDefinitions,
    onFootnoteHover,
    onFootnoteOpen,
  }: {
    node: HastNode;
    variant: Variant;
    onLinkClick?: MarkdownLinkClick;
    blockOffset?: number;
    layout?: Paragraph;
    onBlockMouseUp?: (event: MouseEvent) => void;
    topLevel?: boolean;
    footnoteMode?: "margin" | "popover";
    activeFootnote?: string | null;
    footnoteDefinitions?: FootnoteDefinitions;
    onFootnoteHover?: (id: string | null) => void;
    onFootnoteOpen?: (id: string) => void;
  } = $props();

  const CLASSES: Record<Variant, Record<string, string>> = {
    panel: {
      h1: "mt-5 mb-2 text-[length:var(--text-heading)] font-bold text-foreground first:mt-0",
      h2: "mt-5 mb-2 text-[length:var(--text-body)] font-bold text-foreground first:mt-0",
      h3: "mt-4 mb-2 font-mono text-[length:var(--text-caption)] tracking-[0.1em] text-gold uppercase",
      p: "mb-[13px] text-[length:var(--text-small)] leading-[1.76] text-warm-faint last:mb-0",
      ul: "mb-[13px] ml-2 list-inside list-disc text-[length:var(--text-small)] leading-[1.76] text-warm-faint",
      ol: "mb-[13px] ml-2 list-inside list-decimal text-[length:var(--text-small)] leading-[1.76] text-warm-faint",
      li: "mb-1",
      blockquote:
        "my-3 border-l-2 border-gold-dim pl-3.5 text-[length:var(--text-small)] leading-[1.76] text-warm-faint italic",
      em: "text-warm",
      strong: "font-bold text-foreground",
      code: "rounded-sm bg-code-bg px-1.5 py-0.5 font-mono text-[length:var(--text-caption)] text-gold",
      pre: "mb-4 overflow-x-auto rounded-sm bg-code-bg p-3",
      table: "mb-4 w-full border-collapse text-[length:var(--text-caption)]",
      th: "border-b border-ink-border px-2 py-1.5 text-left font-mono text-gold-muted",
      td: "border-b border-ink-subtle px-2 py-1.5 text-warm-faint",
    },
    article: {
      h1: "mt-8 mb-4 scroll-mt-20 text-[length:var(--text-heading)] font-bold text-foreground first:mt-0 data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      h2: "mt-8 mb-3 scroll-mt-20 text-[length:var(--text-heading)] font-bold text-foreground first:mt-0 data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      h3: "mt-6 mb-2 scroll-mt-20 font-mono text-[length:var(--text-caption)] font-medium tracking-[0.14em] text-gold uppercase data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      p: "mb-4 scroll-mt-20 text-[length:var(--text-body)] leading-[1.85] text-warm-dim data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      ul: "mb-4 ml-2 list-inside list-disc scroll-mt-20 text-[length:var(--text-body)] leading-[1.85] text-warm-dim data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      ol: "mb-4 ml-2 list-inside list-decimal scroll-mt-20 text-[length:var(--text-body)] leading-[1.85] text-warm-dim data-[arrived]:border-l-2 data-[arrived]:border-gold data-[arrived]:bg-gold/10 data-[arrived]:-ml-3.5 data-[arrived]:pl-3",
      li: "mb-1",
      blockquote:
        "my-4 scroll-mt-20 border-l-2 border-gold-dim pl-4 text-[length:var(--text-body)] leading-[1.85] text-warm-faint italic data-[arrived]:border-gold data-[arrived]:bg-gold/10",
      em: "text-warm",
      strong: "font-bold text-foreground",
      code: "rounded-sm bg-code-bg px-1.5 py-0.5 font-mono text-[length:var(--text-small)] text-gold",
      pre: "mb-4 overflow-x-auto rounded-sm bg-code-bg p-4",
      table: "mb-5 w-full border-collapse text-[length:var(--text-small)]",
      th: "border-b border-ink-border px-3 py-2 text-left font-mono text-gold-muted",
      td: "border-b border-ink-subtle px-3 py-2 text-warm-dim",
    },
    answer: {
      h1: "mt-[26px] mb-[11px] text-[length:var(--text-heading)] font-bold text-foreground -tracking-[0.01em] first:mt-0",
      h2: "mt-[26px] mb-[11px] text-[length:var(--text-heading)] font-bold text-foreground -tracking-[0.01em] first:mt-0",
      h3: "mt-[18px] mb-2 font-mono text-[length:var(--text-chrome)] font-medium tracking-[0.14em] text-gold uppercase",
      p: "mb-4 text-[length:var(--text-body)] leading-[1.82] text-warm-dim last:mb-0",
      ul: "mb-2 ml-2 list-inside list-disc text-[length:var(--text-body)] leading-[1.82] text-warm-dim",
      ol: "mb-2 ml-2 list-inside list-decimal text-[length:var(--text-body)] leading-[1.82] text-warm-dim",
      li: "mb-1",
      blockquote: "my-3 border-l-2 border-gold-dim pl-3.5 text-warm-faint italic",
      em: "text-warm",
      strong: "font-bold text-foreground",
      code: "rounded-sm bg-code-bg px-1.5 py-0.5 font-mono text-[length:var(--text-small)] text-gold",
      pre: "mb-4 overflow-x-auto rounded-sm bg-code-bg p-3",
      table: "mb-4 w-full border-collapse text-[length:var(--text-small)]",
      th: "border-b border-ink-border px-2 py-1.5 text-left font-mono text-gold-muted",
      td: "border-b border-ink-subtle px-2 py-1.5 text-warm-dim",
    },
    btw: {
      h1: "mb-2 text-[length:var(--text-small)] font-bold text-foreground",
      h2: "mb-2 text-[length:var(--text-small)] font-bold text-foreground",
      h3: "mb-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold uppercase",
      p: "mb-2 last:mb-0",
      ul: "mb-1 ml-2 list-inside list-disc",
      ol: "mb-1 ml-2 list-inside list-decimal",
      li: "mb-0.5",
      blockquote: "my-1.5 border-l-2 border-gold-dim pl-2.5 text-warm-faint italic",
      em: "text-warm",
      strong: "font-bold text-foreground",
      code: "rounded-sm bg-code-bg px-1 py-0.5 font-mono text-[length:var(--text-chrome)] text-gold",
      pre: "mb-3 overflow-x-auto rounded-sm bg-code-bg p-2.5",
      table: "mb-3 w-full border-collapse text-[length:var(--text-chrome)]",
      th: "border-b border-ink-border px-2 py-1 text-left font-mono text-gold-muted",
      td: "border-b border-ink-subtle px-2 py-1 text-warm-faint",
    },
  };

  function attributeName(name: string): string {
    if (name === "className") return "class";
    if (name === "htmlFor") return "for";
    if (name.startsWith("data") || name.startsWith("aria")) {
      return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    }
    return name;
  }

  function attributes(properties: Record<string, unknown> | undefined) {
    const output: Record<string, string | number | boolean | undefined> = {};
    for (const [name, value] of Object.entries(properties ?? {})) {
      if (name === "className" || name === "href" || name === "src" || value == null) continue;
      const key = attributeName(name);
      if (Array.isArray(value)) output[key] = value.join(" ");
      else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
        output[key] = value;
    }
    return output;
  }

  function propertyClass(properties: Record<string, unknown> | undefined): string {
    const value = properties?.className;
    return Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "";
  }

  const attrs = $derived(attributes(node.properties));
  const popoverAttrs = $derived.by(() => {
    const { id: _id, ...rest } = attrs;
    return rest;
  });
  const tag = $derived(node.tagName ?? "span");
  const className = $derived(cn(CLASSES[variant][tag], propertyClass(node.properties)));
  const footnoteId = $derived(
    typeof node.properties?.dataMarginNoteId === "string" ? node.properties.dataMarginNoteId : null,
  );
  const link = $derived(tag === "a" ? linkDestination(node.properties?.href) : undefined);
  const imageSrc = $derived(tag === "img" ? webHref(node.properties?.src) : undefined);
  const citation = $derived(
    typeof node.properties?.dataCitation === "string" ? node.properties.dataCitation : null,
  );
  const section = $derived(citation && link ? citedPassage(link.href) : null);
  const sectionLink = $derived(
    section !== null &&
      node.children?.length === 1 &&
      node.children[0]?.value === sectionLabel(section),
  );
  const elementId = $derived(typeof node.properties?.id === "string" ? node.properties.id : null);
  const footnoteContent = $derived(footnoteId ? (footnoteDefinitions?.[footnoteId] ?? null) : null);
</script>

{#snippet childNodes()}
  {#each node.children ?? [] as child, index (`${index}-${child.position?.start?.offset ?? ""}`)}
    <HastNodeView
      node={child}
      {layout}
      {variant}
      {onLinkClick}
      topLevel={node.type === "root"}
      {footnoteMode}
      {activeFootnote}
      {footnoteDefinitions}
      {onFootnoteHover}
      {onFootnoteOpen}
    />
  {/each}
{/snippet}

{#if node.type === "root"}
  {@render childNodes()}
{:else if node.type === "text"}
  {@const pieces = layout?.get(node)}
  {#if pieces}
    {#each pieces as piece}
      <span
        class="typeset"
        data-end={piece.end}
        style:letter-spacing={`${piece.letterSpacing}px`}
        style:word-spacing={`${piece.wordSpacing}px`}
        style:margin-left={`${-piece.hang}px`}>{piece.text}</span
      >
    {/each}
  {:else}
    {node.value ?? ""}
  {/if}
{:else if node.type === "element" && tag === "a"}
  {#if !link}
    {@render childNodes()}
  {:else if footnoteContent && footnoteMode === "popover"}
    {#if elementId}<span id={elementId} class="sr-only" aria-hidden="true"></span>{/if}<Popover.Root
    >
      <Popover.Trigger>
        {#snippet child({ props })}
          <a
            {...popoverAttrs}
            {...props}
            href={link.href}
            onclick={(event) => {
              event.preventDefault();
              (props.onclick as ((event: MouseEvent) => void) | undefined)?.(event);
            }}
            class={cn(
              "text-gold underline decoration-gold/30 underline-offset-2 transition-colors hover:decoration-gold/60",
              className,
            )}
          >
            {@render childNodes()}
          </a>
        {/snippet}
      </Popover.Trigger><Popover.Content
        data-footnote-popover
        side="top"
        class="w-[min(22rem,calc(100vw-2rem))] border border-gold-dim bg-popover p-3 text-left font-serif text-[length:var(--text-caption)] leading-[1.65] text-warm-faint shadow-[0_8px_28px_rgba(0,0,0,0.35)]"
      >
        <HastNodeView
          node={{ type: "root", children: footnoteContent }}
          variant="panel"
          {onLinkClick}
          footnoteMode="popover"
          {footnoteDefinitions}
        />
      </Popover.Content></Popover.Root
    >{:else}
    {#if !node.reference}<a
        {...attrs}
        href={link.href}
        target={link.kind === "web" ? "_blank" : undefined}
        rel={link.kind === "web" ? "noopener noreferrer" : undefined}
        onclick={(event) => {
          if (footnoteId && onFootnoteOpen) {
            event.preventDefault();
            onFootnoteOpen(footnoteId);
            return;
          }
          onLinkClick?.(link, event);
        }}
        onmouseenter={() => footnoteId && onFootnoteHover?.(footnoteId)}
        onmouseleave={() => footnoteId && onFootnoteHover?.(null)}
        onfocus={() => footnoteId && onFootnoteHover?.(footnoteId)}
        onblur={() => footnoteId && onFootnoteHover?.(null)}
        class={cn(
          "text-gold underline decoration-gold/30 underline-offset-2 transition-colors hover:decoration-gold/60 data-[peeking]:decoration-gold/70",
          footnoteId && activeFootnote === footnoteId && "text-warm-dim decoration-gold/60",
          className,
        )}
      >
        {@render childNodes()}
      </a>{/if}{#if citation && !sectionLink}{@const piece = layout?.get(node)?.[0]}<span
        class:typeset={piece !== undefined}
        data-end={piece?.end}
        ><sup class="ml-px"
          ><button
            type="button"
            data-citation-ref={citation}
            data-hrefs={node.reference?.hrefs.join(" ")}
            data-label={node.reference?.label}
            aria-label={node.reference
              ? `Source ${citation}: ${node.reference.label}`
              : `source ${citation}`}
            class="relative cursor-pointer font-mono text-[10px] leading-none text-gold before:absolute before:-inset-x-1.5 before:-inset-y-2 hover:text-gold-hover"
            >{citation}</button
          ></sup
        ></span
      >{/if}
  {/if}
{:else if node.type === "element" && tag === "img"}
  {@const alt = typeof node.properties?.alt === "string" ? node.properties.alt : ""}
  {#if imageSrc}
    <img {...attrs} src={imageSrc} {alt} class={className || undefined} />
  {:else}
    {alt}
  {/if}
{:else if node.type === "element"}
  <svelte:element
    this={tag}
    {...attrs}
    data-block-offset={blockOffset}
    data-typeset={layout && tag === "p" ? "" : undefined}
    data-footnote-block={topLevel ? "" : undefined}
    class={className || undefined}
    onmouseup={(event) => {
      if (blockOffset != null) onBlockMouseUp?.(event);
    }}
  >
    {@render childNodes()}
  </svelte:element>
{/if}

<style>
  @media screen {
    [data-typeset] {
      white-space: nowrap;
    }
    .typeset {
      font-variant-ligatures: none;
      white-space: nowrap;
    }
    .typeset[data-end]::after {
      content: "\A";
      white-space: pre;
    }
    .typeset[data-end="hyphen"]::after {
      content: "-\A";
    }
  }
  @media print {
    .typeset {
      margin-left: 0 !important;
      letter-spacing: normal !important;
      word-spacing: normal !important;
    }
  }
</style>
