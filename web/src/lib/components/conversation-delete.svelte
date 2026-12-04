<script lang="ts">
  import Trash2 from "@lucide/svelte/icons/trash-2";

  import { Button } from "#lib/components/ui/button/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import { POPOVER_SURFACE_CLASS } from "#lib/control-styles.ts";

  let {
    question,
    toolbar = false,
    busy = false,
    error = null,
    onDelete,
    open = $bindable(false),
  }: {
    question: string;
    toolbar?: boolean;
    busy?: boolean;
    error?: string | null;
    onDelete: () => Promise<unknown>;
    open?: boolean;
  } = $props();

  async function confirm() {
    if (busy) return;
    try {
      await onDelete();
      open = false;
    } catch {
      return;
    }
  }
</script>

<AlertDialog.Root bind:open>
  <AlertDialog.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size={toolbar ? "icon-sm" : "icon-xs"}
        aria-label="delete conversation"
        title={toolbar ? "Delete" : undefined}
        disabled={busy}
        class={toolbar
          ? "shrink-0 text-warm-ghost hover:bg-ink-raised hover:text-gold"
          : "mr-2 shrink-0 text-warm-ghost opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-transparent hover:text-gold focus-visible:opacity-100 [@media(hover:none)]:opacity-100"}
      >
        <Trash2 class={toolbar ? "size-[15px]" : "size-3.5"} />
      </Button>
    {/snippet}
  </AlertDialog.Trigger>
  <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
    <AlertDialog.Header>
      <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
        Delete this conversation?
      </AlertDialog.Title>
      <AlertDialog.Description
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-warm-ghost"
      >
        This removes it for good, with any notes on its answers and any link you shared to it.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <div class="rounded-sm border border-gold-dim/70 bg-gold/5 px-3 py-2">
      <p class="font-serif text-[length:var(--text-small)] text-warm-dim [overflow-wrap:anywhere]">
        {question}
      </p>
    </div>
    {#if error}
      <p
        role="alert"
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-destructive"
      >
        {error}
      </p>
    {/if}
    <AlertDialog.Footer>
      <AlertDialog.Cancel
        disabled={busy}
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]"
      >
        cancel
      </AlertDialog.Cancel>
      <AlertDialog.Action
        disabled={busy}
        onclick={(event) => {
          event.preventDefault();
          void confirm();
        }}
        class="border border-destructive/60 bg-destructive/10 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-destructive hover:bg-destructive/20 disabled:opacity-40"
      >
        {busy ? "deleting…" : "delete conversation"}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
