<script lang="ts">
  import { sessionTitleLimit } from "@great-minds/domain";
  import Check from "@lucide/svelte/icons/check";
  import Pencil from "@lucide/svelte/icons/pencil";
  import X from "@lucide/svelte/icons/x";
  import { tick } from "svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import type { Conversation } from "#lib/conversation.svelte.ts";

  let {
    session,
    readOnly,
    canGenerate,
  }: { session: Conversation; readOnly: boolean; canGenerate: boolean } = $props();
  let editing = $state(false);
  let draft = $state("");
  let saving = $state(false);
  let error = $state("");
  let field = $state<HTMLInputElement>();
  let edit = $state<HTMLButtonElement>();

  async function toggle(open: boolean) {
    editing = open;
    error = "";
    draft = session.savedTitle ?? "";
    await tick();
    if (open) {
      field?.focus();
      field?.select();
    } else edit?.focus({ preventScroll: true });
  }

  async function save(title?: string) {
    if (saving) return;
    saving = true;
    error = "";
    const saved = await session.saveTitle(title);
    saving = false;
    if (saved) await toggle(false);
    else
      error = title
        ? "Couldn't save the title. Try again."
        : "Couldn't generate a title. You can enter one instead.";
  }
</script>

<div class={session.origin?.passage ? "mb-1.5 md:mb-2" : "mb-4"} data-morph="conv-title">
  {#if editing}
    <form
      onsubmit={(e) => {
        e.preventDefault();
        if (draft.trim()) void save(draft.trim());
      }}
    >
      <div class="flex items-center gap-1">
        <input
          bind:this={field}
          bind:value={draft}
          aria-label="Conversation title"
          placeholder="Conversation title"
          maxlength={sessionTitleLimit}
          disabled={saving}
          class="min-w-0 flex-1 border-b border-gold bg-transparent py-1 font-serif text-xl text-warm caret-gold outline-none"
          onkeydown={(e) => {
            if (!saving && !e.isComposing && e.key === "Escape") void toggle(false);
          }}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon"
          aria-label="Save title"
          disabled={saving || !draft.trim()}><Check /></Button
        >
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Cancel rename"
          disabled={saving}
          onclick={() => toggle(false)}><X /></Button
        >
      </div>
      {#if canGenerate && !session.savedTitle && !draft.trim()}
        <button
          type="button"
          disabled={saving || session.generatingTitle}
          class="min-h-10 font-mono text-[length:var(--text-chrome)] text-gold disabled:text-warm-ghost"
          onclick={() => save()}
          >{session.generatingTitle ? "Generating…" : "Generate title"}</button
        >
      {/if}
      {#if error}<p role="alert" class="mt-1 text-small text-destructive">{error}</p>{/if}
    </form>
  {:else}
    <div class="flex items-start">
      <h1
        class="min-w-0 font-serif text-[23px] leading-[29px] tracking-[-.04em] text-balance text-warm [overflow-wrap:anywhere] max-[360px]:text-[21px] max-[360px]:leading-[27px] md:text-[28px] md:leading-[35px]"
      >
        {session.savedTitle ?? "Conversation"}
      </h1>
      {#if !readOnly && session.sessionId}
        <button
          bind:this={edit}
          type="button"
          aria-label="Rename conversation"
          title="Rename conversation"
          onclick={() => toggle(true)}
          class="-my-[7px] -mr-3.5 inline-grid size-11 shrink-0 place-items-center text-warm-ghost hover:text-gold md:-my-1"
          ><Pencil size={14} /></button
        >
      {/if}
    </div>
  {/if}
</div>
