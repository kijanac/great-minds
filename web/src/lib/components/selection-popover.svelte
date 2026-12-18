<script lang="ts">
  import Pencil from "@lucide/svelte/icons/pencil";
  import Reply from "@lucide/svelte/icons/reply";
  import { innerHeight, innerWidth } from "svelte/reactivity/window";
  import type { SelectionInfo } from "#lib/types.ts";

  let {
    info,
    onFollowUp,
    onBtw,
    onSuggest,
    onDismiss,
  }: {
    info: SelectionInfo;
    onFollowUp?: () => void;
    onBtw: () => void;
    onSuggest?: () => void;
    onDismiss: () => void;
  } = $props();

  let root: HTMLDivElement | null = $state(null);
  let width = $state(0);
  let height = $state(0);
  const above = $derived(info.first.top >= height + 20);
  const docked = $derived(!above && info.last.bottom + height + 20 > (innerHeight.current ?? 0));
  const line = $derived(above ? info.first : info.last);
  const center = $derived(line.left + line.width / 2);
  const left = $derived(
    Math.max(8, Math.min(center - width / 2, (innerWidth.current ?? 0) - width - 8)),
  );
  const top = $derived(above ? line.top - height - 12 : line.bottom + 12);
  let returnFocus: HTMLElement | null = null;
  let entered = false;

  function handleKeydown(event: KeyboardEvent) {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (root?.contains(document.activeElement)) returnFocus?.focus({ preventScroll: true });
      onDismiss();
    } else if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !entered &&
      !root?.contains(document.activeElement)
    ) {
      event.preventDefault();
      entered = true;
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      root?.querySelector("button")?.focus({ preventScroll: true });
    }
  }

  function handleOutsideMouseDown(event: MouseEvent) {
    if (event.target instanceof Node && root?.contains(event.target)) event.preventDefault();
    else onDismiss();
  }
</script>

<svelte:window onscrollcapture={onDismiss} />
<svelte:document onkeydown={handleKeydown} onmousedown={handleOutsideMouseDown} />

<div
  bind:this={root}
  bind:offsetWidth={width}
  bind:offsetHeight={height}
  data-popover
  role="group"
  aria-label="Actions for selected passage"
  class="ink fixed z-[300] flex w-max max-w-[calc(100vw-1rem)] flex-wrap items-center rounded-[5px] px-[3px] py-px font-serif text-[14px] tracking-[-0.015em] motion-safe:animate-[pop-in_180ms_ease-out]"
  style:left={docked ? `calc(50% - ${width / 2}px)` : `${left}px`}
  style:top={docked ? undefined : `${top}px`}
  style:bottom={docked ? "max(1rem,env(safe-area-inset-bottom))" : undefined}
  style:visibility={height ? "visible" : "hidden"}
>
  {#if !docked}<span
      class="absolute size-2.5 rotate-45 bg-inherit"
      style:top={above ? undefined : "-4px"}
      style:bottom={above ? "-4px" : undefined}
      style:left={`clamp(10px,${center - left - 5}px,100% - 20px)`}
    ></span>{/if}
  {#if onFollowUp}<button type="button" onclick={onFollowUp}><Reply size={16} />Add to reply</button
    >{/if}
  <button type="button" class="btw" onclick={onBtw}>btw</button>
  {#if onSuggest}<button type="button" onclick={onSuggest}><Pencil size={15} />Suggest</button>{/if}
</div>

<style>
  .ink {
    background: #292318;
    color: #f6efdf;
    --brass: #e1c588;
    --mint: #b6d59d;
    box-shadow:
      0 2px 4px #160e0526,
      0 6px 18px #2518071a;
  }
  :global(.dark) .ink {
    background: #e5dbc6;
    color: #251e14;
    --brass: #755519;
    --mint: #31572b;
  }
  button {
    display: flex;
    position: relative;
    align-items: center;
    gap: 8px;
    min-height: 44px;
    padding: 0 15px;
    outline-offset: -3px;
  }
  button + button::before {
    content: "";
    position: absolute;
    left: 0;
    height: 18px;
    border-left: 1px solid color-mix(in srgb, var(--brass) 35%, transparent);
  }
  button :global(svg) {
    color: var(--brass);
  }
  .btw {
    font-size: 17px;
    font-style: italic;
    letter-spacing: -0.035em;
    color: var(--mint);
  }
  button:is(:hover, :focus-visible, :active) {
    background: color-mix(in srgb, currentColor 10%, transparent);
  }
</style>
