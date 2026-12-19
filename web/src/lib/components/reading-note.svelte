<script lang="ts">
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import ChevronLeft from "@lucide/svelte/icons/chevron-left";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import X from "@lucide/svelte/icons/x";
  import type { Snippet } from "svelte";

  let {
    anchor,
    margin,
    number,
    byline,
    detail,
    title,
    action,
    count,
    onStep,
    sections,
    passageHref,
    onDismiss,
    children,
  }: {
    anchor: HTMLElement;
    margin: boolean;
    number: number;
    byline?: string | null;
    detail?: string;
    title?: string;
    action?: { label: string; open: (event: MouseEvent) => void };
    count?: number;
    onStep?: (n: number) => void;
    sections?: Snippet;
    passageHref?: string;
    onDismiss: (restore: boolean) => void;
    children: Snippet;
  } = $props();
  let surface: HTMLElement;
  let previous: HTMLElement | undefined;
  const id = $props.id();
  const label = $derived(count ? `Footnote ${number}` : `Citation ${number}`);

  $effect(() => {
    const trigger = anchor;
    const pane = trigger.closest<HTMLElement>("[data-reading-pane]");
    const body = trigger.closest<HTMLElement>("[data-note-body]");
    const beside = margin;
    trigger.setAttribute("data-peeking", "");
    trigger.setAttribute("aria-controls", id);
    surface.style.removeProperty("top");
    surface.style.removeProperty("max-height");
    if (!beside && count && pane && previous && previous !== trigger) {
      const area = pane.getBoundingClientRect();
      const sheet = surface.getBoundingClientRect();
      const top = surface.hasAttribute("data-above") ? sheet.bottom : area.top;
      const bottom = surface.hasAttribute("data-above") ? area.bottom : sheet.top;
      const ref = trigger.getBoundingClientRect();
      if (ref.top < top + 16 || ref.bottom > bottom - 16)
        pane.scrollTop += ref.top - (top + bottom) / 2;
    }
    previous = trigger;
    if (beside) surface.removeAttribute("data-above");
    function place() {
      if (!trigger.isConnected) return onDismiss(false);
      const area = pane?.getBoundingClientRect();
      const top = Math.max(0, area?.top ?? 0);
      const bottom = Math.min(innerHeight, area?.bottom ?? innerHeight);
      const ref = trigger.getBoundingClientRect();
      if (beside && body) {
        if (ref.bottom < top || ref.top > bottom) return onDismiss(false);
        const left = body.getBoundingClientRect().right + 36;
        surface.style.left = `${left}px`;
        surface.style.width = `${Math.min(310, innerWidth - left - 20)}px`;
        surface.style.maxHeight = `${bottom - top - 16}px`;
        const y = Math.max(top + 8, Math.min(ref.top - 15, bottom - surface.offsetHeight - 8));
        surface.style.top = `${y}px`;
        surface.style.setProperty(
          "--tip",
          `${Math.max(6, Math.min(surface.offsetHeight - 6, ref.top + ref.height / 2 - y))}px`,
        );
      } else {
        surface.style.left = `${area?.left ?? 0}px`;
        surface.style.width = `${area?.width ?? innerWidth}px`;
        const space = surface.offsetHeight + 12;
        if (ref.top < space || ref.bottom > innerHeight - space)
          surface.toggleAttribute("data-above", ref.top > innerHeight - ref.bottom);
      }
    }
    const observer = new ResizeObserver(place);
    observer.observe(surface);
    if (pane) observer.observe(pane);
    if (beside && body) observer.observe(body);
    place();
    if (beside) window.addEventListener("scroll", place, true);
    return () => {
      trigger.removeAttribute("data-peeking");
      trigger.removeAttribute("aria-controls");
      observer.disconnect();
      window.removeEventListener("scroll", place, true);
    };
  });

  function outside(event: Event) {
    if (
      !(event.target instanceof Node) ||
      surface.contains(event.target) ||
      anchor.contains(event.target)
    )
      return;
    if (event.target instanceof Element && event.target.closest("[data-popover-content]")) return;
    if (
      event.type === "mouseover" &&
      (!(event.target instanceof Element) ||
        !event.target.closest("[data-footnote-ref],a[data-citation],[data-citation-ref]"))
    )
      return;
    onDismiss(false);
  }
  function key(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onDismiss(true);
    } else if (event.key === "Tab" && !event.shiftKey && event.target === anchor) {
      event.preventDefault();
      surface.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  }
</script>

<svelte:window
  onmouseovercapture={margin ? outside : undefined}
  onpointerdowncapture={outside}
  onfocusin={outside}
/>
<svelte:document onkeydown={key} />
<aside
  bind:this={surface}
  {id}
  aria-label={label}
  class:margin
  class:passage={passageHref !== undefined}
  class="note fixed z-[150] flex flex-col font-serif text-[14px] leading-[1.65] wrap-anywhere print:hidden"
  data-citation-card={(!count && !margin) || undefined}
  data-citation-peek={(!count && margin) || undefined}
  data-margin-note={(count && margin) || undefined}
  data-footnote-popover={(count && !margin) || undefined}
>
  <div class="flex min-h-11 shrink-0 items-center gap-2.5 text-(--note-accent)">
    <span class="text-[21px] leading-none italic">{number}</span>
    {#if byline}
      <span class="min-w-0 max-h-[2lh] overflow-y-auto overscroll-contain leading-[1.45] italic"
        >{byline}</span
      >
    {/if}
    <span class="flex-1 border-t border-current/40"></span>
    {#if detail}<span class="shrink-0 font-mono text-[10px] text-warm-ghost">{detail}</span>{/if}
    <button
      type="button"
      class="grid size-11 shrink-0 place-items-center text-warm-ghost"
      class:-mr-3={!margin}
      aria-label="Close preview"
      onclick={() => onDismiss(true)}><X size={15} /></button
    >
  </div>
  {#key passageHref ?? anchor}
    <div
      class="copy min-h-0 flex-auto overflow-y-auto overscroll-contain pb-1.5"
      aria-live="polite"
    >
      {#if title}<div
          class="mb-2 text-[17px] leading-[1.4] tracking-[-0.025em] text-balance text-(--note-title)"
        >
          {title}
        </div>{/if}
      {@render children()}
    </div>
  {/key}
  {#if action || sections || (count && count > 1)}
    <div class="flex shrink-0 items-center justify-between text-(--note-accent)">
      {#if action}<button
          type="button"
          class="flex min-h-11 shrink-0 items-center gap-2 text-left text-[15px] italic hover:underline underline-offset-4"
          onclick={action.open}>{action.label}<ArrowRight size={16} /></button
        >{/if}
      {@render sections?.()}
      {#if count && count > 1}
        <div class="ml-auto flex items-center font-mono text-[11px]" class:-mr-3={!margin}>
          <button
            type="button"
            aria-label="Previous note"
            disabled={number === 1}
            onclick={() => onStep?.(number - 1)}
            class="grid size-11 place-items-center disabled:opacity-30"
            ><ChevronLeft size={17} /></button
          >
          {number} / {count}
          <button
            type="button"
            aria-label="Next note"
            disabled={number === count}
            onclick={() => onStep?.(number + 1)}
            class="grid size-11 place-items-center disabled:opacity-30"
            ><ChevronRight size={17} /></button
          >
        </div>
      {/if}
    </div>
  {/if}
</aside>

<style>
  .note {
    color: var(--note-ink);
    padding-bottom: 7px;
  }
  .margin {
    border-bottom: 1px solid var(--ink-border);
  }
  .margin::before,
  .margin::after {
    content: "";
    position: absolute;
    top: var(--tip);
    right: calc(100% + 8px);
    width: 16px;
    height: 1px;
    background: var(--note-accent);
  }
  .margin::after {
    right: calc(100% + 22px);
    width: 5px;
    height: 5px;
    transform: translateY(-2px) rotate(45deg);
  }
  .note:not(.margin) {
    bottom: 0;
    background: var(--background);
    border-top: 1px solid var(--note-accent);
    padding: 0 max(20px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom))
      max(20px, env(safe-area-inset-left));
    height: min(16rem, 46dvh);
    box-shadow: 0 -8px 26px #2518070d;
  }
  .note:global([data-above]) {
    top: 0;
    bottom: auto;
    border-top: 0;
    border-bottom: 1px solid var(--note-accent);
    padding-block: max(6px, env(safe-area-inset-top)) 4px;
  }
  .note.passage:not(.margin) {
    height: min(20rem, 46dvh);
  }
  .margin[data-citation-peek] {
    height: 16rem;
  }
  .margin.passage {
    height: 22rem;
  }
  .note > * {
    width: 100%;
    margin-inline: auto;
    max-width: 660px;
  }
  .copy :global(p) {
    color: inherit;
    line-height: inherit;
  }
  button:hover:not(:disabled) {
    color: var(--gold-hover);
  }
  @media (prefers-reduced-motion: no-preference) {
    .note {
      animation: pop-in 180ms ease-out;
    }
  }
</style>
