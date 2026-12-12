<script lang="ts">
  import { tick } from "svelte";

  import { Button } from "#lib/components/ui/button/index.ts";
  import { SETTINGS_ACTION_CLASS } from "#lib/control-styles.ts";
  import type { PeopleAction, ServerAction } from "#lib/hooks/use-people.svelte.ts";

  const {
    adminAction,
    pending,
    onChange,
  }: {
    adminAction: Exclude<ServerAction, "remove-access"> | null;
    pending: { action: PeopleAction; message: string } | null;
    onChange: (action: ServerAction) => void;
  } = $props();
  const id = $props.id();
  const actionClass = `${SETTINGS_ACTION_CLASS} min-h-11 font-normal`;
  const actions = {
    "make-admin": {
      label: "Make admin",
      description: "Admins can approve people and make other admins.",
    },
    "remove-admin": {
      label: "Remove as admin",
      description: "They keep server access and vault roles.",
    },
    "remove-access": {
      label: "Remove server access",
      description: "Signs them out. Vault roles are kept.",
    },
  } satisfies Record<ServerAction, { label: string; description: string }>;
  const available = $derived<ServerAction[]>(
    adminAction === null ? ["remove-access"] : [adminAction, "remove-access"],
  );
  let confirming = $state<ServerAction | null>(null);
  const confirmation = $derived(
    confirming !== null && available.includes(confirming) ? confirming : null,
  );
  const shown = $derived(confirmation !== null ? [confirmation] : available);
  const focus = (key: string) =>
    document.getElementById(`${id}-${key}`)?.focus({ preventScroll: true });

  async function activate(action: ServerAction) {
    if (pending !== null) return;
    if (confirmation === action) {
      confirming = null;
      onChange(action);
    } else {
      confirming = action;
      await tick();
      focus("cancel");
    }
  }
</script>

{#if confirmation !== null}
  <p id={`${id}-description`} class="mt-1 font-mono text-chrome text-warm-dim">
    {actions[confirmation].description}
  </p>
{/if}
<div class="-ml-2 flex flex-wrap items-center gap-1">
  {#each shown as action (action)}
    <Button
      id={`${id}-${action}`}
      variant="ghost"
      class={`${actionClass} ${confirmation === action && action !== "make-admin" ? "text-destructive hover:text-destructive" : ""}`}
      aria-describedby={confirmation === action ? `${id}-description` : undefined}
      disabled={pending !== null}
      onclick={() => activate(action)}
    >
      {pending?.action === action
        ? pending.message
        : `${actions[action].label}${confirmation === action ? "" : "…"}`}
    </Button>
  {/each}
  {#if confirmation !== null}
    <Button
      id={`${id}-cancel`}
      variant="ghost"
      class={actionClass}
      aria-describedby={`${id}-description`}
      disabled={pending !== null}
      onclick={async () => {
        const cancelled = confirmation;
        confirming = null;
        await tick();
        if (cancelled !== null) focus(cancelled);
      }}>Cancel</Button
    >
  {/if}
</div>
