<script lang="ts">
  import Maximize from "@lucide/svelte/icons/maximize";
  import Minimize from "@lucide/svelte/icons/minimize";
  import { Dialog } from "bits-ui";
  import { tick } from "svelte";
  import { Button } from "#lib/components/ui/button/index.ts";

  let {
    value = $bindable(),
    input = $bindable(null),
    placeholder,
    label,
    article = false,
    disabled = false,
    blocked = false,
    reading = false,
    open = false,
    onFocus,
    onInput,
    onSubmit,
  }: {
    value: string;
    input?: HTMLTextAreaElement | null;
    placeholder: string;
    label: string;
    article?: boolean;
    disabled?: boolean;
    blocked?: boolean;
    reading?: boolean;
    open?: boolean;
    onFocus?: (focused: boolean) => void;
    onInput?: () => void;
    onSubmit: () => void;
  } = $props();
  let expanded = $state(false);
  let editor: HTMLTextAreaElement;
  const long = $derived(!reading && (value.includes("\n") || value.length > 90));
  const words = $derived(value.match(/\S+/gu)?.length ?? 0);
  const canSubmit = $derived(!disabled && !blocked && !!value.trim());

  function submit() {
    if (!canSubmit) return;
    expanded = false;
    onSubmit();
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === "Escape" && !expanded && article) {
      value = "";
      input?.blur();
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    if (
      !event.metaKey &&
      !event.ctrlKey &&
      (long || expanded || matchMedia("(pointer: coarse)").matches)
    )
      return;
    event.preventDefault();
    submit();
  }
  async function expand(next: boolean) {
    const from = expanded ? editor : input;
    const start = from?.selectionStart ?? value.length;
    const end = from?.selectionEnd ?? start;
    expanded = next;
    await tick();
    const to = next ? editor : input;
    to?.focus();
    to?.setSelectionRange(start, end);
  }
</script>

{#snippet action(large: boolean)}
  <Button
    onclick={submit}
    disabled={!canSubmit}
    class={`h-auto bg-gold font-mono text-[length:var(--text-chrome)] font-medium tracking-[0.1em] text-primary-foreground hover:bg-gold-hover disabled:bg-interactive-ghost disabled:text-muted-foreground disabled:opacity-100 ${large ? "min-h-10 rounded-sm px-5" : "self-stretch rounded-none px-3 sm:px-[18px]"}`}
    >{reading ? "read" : "ask"}</Button
  >
{/snippet}

{#snippet tools()}
  <div
    class="flex w-full items-center gap-1 px-2 pb-2 font-mono text-[length:var(--text-chrome)] text-warm-ghost"
  >
    <button
      type="button"
      class="grid size-11 place-items-center hover:text-gold"
      aria-label={expanded ? "Collapse editor" : "Expand editor"}
      onclick={() => expand(!expanded)}
    >
      {#if expanded}<Minimize size={16} />{:else}<Maximize size={16} />{/if}
    </button>
    <span class="mr-auto">{words} {words === 1 ? "word" : "words"}</span>
    {@render action(true)}
  </div>
{/snippet}

<div
  class={`flex min-w-0 flex-1 overflow-hidden border border-input bg-secondary transition-colors focus-within:border-ring ${open ? "rounded-t-sm border-b-transparent" : "rounded-sm"} ${long ? "flex-col" : ""} ${article ? "max-w-[400px]" : "w-full"} ${disabled ? "opacity-45" : ""}`}
>
  <textarea
    bind:this={input}
    bind:value
    rows={1}
    aria-label={label}
    {placeholder}
    {disabled}
    class={`field-sizing-content min-w-0 resize-none bg-transparent font-serif text-[length:var(--text-body)] leading-[1.65] text-foreground caret-gold outline-none placeholder:text-input ${long ? "w-full" : "flex-1"} ${article ? "max-h-[30dvh] px-3 py-2" : "max-h-[50dvh] px-4 py-3"}`}
    onkeydown={keydown}
    oninput={onInput}
    onfocus={() => onFocus?.(true)}
    onblur={() => onFocus?.(false)}></textarea>
  {#if long}{@render tools()}{:else}{@render action(false)}{/if}
</div>

<Dialog.Root bind:open={expanded} onOpenChange={(next) => expand(next)}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-[180] bg-black/20" />
    <Dialog.Content
      class="fixed inset-0 z-[200] m-auto flex h-dvh w-full max-w-[740px] flex-col bg-background p-3 outline-none sm:h-[85dvh] sm:rounded-sm sm:p-5"
    >
      <Dialog.Title class="sr-only">{label}</Dialog.Title>
      <textarea
        bind:this={editor}
        bind:value
        aria-label={label}
        {placeholder}
        class="min-h-0 flex-1 resize-none bg-transparent p-3 font-serif text-base leading-[1.8] text-warm caret-gold outline-none"
        onkeydown={keydown}
        oninput={onInput}></textarea>
      <div class="border-t border-ink-border pt-2">{@render tools()}</div>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>
