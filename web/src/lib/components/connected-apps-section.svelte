<script lang="ts">
  import type { OAuthConnection } from "@great-minds/domain";
  import Check from "@lucide/svelte/icons/check";
  import Copy from "@lucide/svelte/icons/copy";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import { API_BASE } from "#lib/api/base-url.ts";
  import AccessRow from "#lib/components/access-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import {
    DESTRUCTIVE_ACTION_CLASS,
    DIALOG_DESCRIPTION_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { accessText, formatShortDate } from "#lib/utils.ts";

  const queryClient = useQueryClient();
  const connectionsQuery = createQuery(() => ({
    queryKey: ["connections"],
    queryFn: () => run(api.auth.listConnections({})),
  }));
  const revoke = createMutation(() => ({
    mutationFn: (grantId: string) =>
      run(api.auth.revokeConnection({ params: { grant_id: grantId } })),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
    },
  }));

  const mcpAddress = new URL(`${API_BASE}/mcp`, window.location.origin).href;
  let copied = $state(false);
  let connecting = $state(false);

  async function copyAddress(): Promise<void> {
    await navigator.clipboard.writeText(mcpAddress);
    copied = true;
    window.setTimeout(() => (copied = false), 1500);
  }

  let confirmOpen = $state(false);
  let selected = $state<OAuthConnection | null>(null);

  const connections = $derived(connectionsQuery.data ?? []);

  const nameOf = (connection: OAuthConnection) =>
    connection.computer === null
      ? (connection.client_name ?? "An app")
      : `${connection.client_name ?? "An app"} on ${connection.computer}`;

  const summaryOf = (connection: OAuthConnection) =>
    connection.last_used_at === null
      ? "never used"
      : `last used ${formatShortDate(connection.last_used_at)}`;

  const detailsOf = (connection: OAuthConnection) => [
    { label: "access", value: accessText(connection) },
    { label: "vaults", value: "all vaults" },
    { label: "approved", value: formatShortDate(connection.created_at) },
  ];

  function askToRevoke(connection: OAuthConnection): void {
    selected = connection;
    confirmOpen = true;
  }

  async function confirmRevoke(): Promise<void> {
    if (selected === null || revoke.isPending) return;
    await revoke.mutateAsync(selected.grant_id);
    confirmOpen = false;
    selected = null;
  }
</script>

<SettingsSection title="Connected apps">
  {#snippet action()}
    {#if !connecting}
      <Button variant="ghost" onclick={() => (connecting = true)} class={SETTINGS_ACTION_CLASS}>
        <Plus class="size-3" />
        connect an app
      </Button>
    {/if}
  {/snippet}

  {#if connecting}
    <div class="mb-6 rounded-sm border border-ink-subtle bg-ink-raised p-4">
      <div class="mb-3 flex items-start justify-between gap-3">
        <div class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
          Add this address in your app, then approve it here.
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          onclick={() => (connecting = false)}
          aria-label="close"
          class="shrink-0 text-warm-ghost hover:text-warm"
        >
          <X size={12} />
        </Button>
      </div>
      <div class="flex items-center gap-2">
        <code
          class="flex-1 rounded-sm bg-ink px-3 py-2 font-mono text-[length:var(--text-small)] break-all text-warm"
        >
          {mcpAddress}
        </code>
        <Button
          variant="ghost"
          size="icon-sm"
          onclick={() => void copyAddress()}
          class="shrink-0 text-warm-ghost hover:text-gold"
          aria-label="copy"
        >
          {#if copied}<Check size={14} />{:else}<Copy size={14} />{/if}
        </Button>
      </div>
    </div>
  {/if}
  {#if connectionsQuery.isLoading && connections.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>loading…</p>
  {:else if connections.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>no apps signed in</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each connections as connection (connection.grant_id)}
        <AccessRow
          name={nameOf(connection)}
          summary={summaryOf(connection)}
          details={detailsOf(connection)}
          removeText="sign out"
          onRemove={() => askToRevoke(connection)}
        />
      {/each}
    </ul>
  {/if}
</SettingsSection>

<AlertDialog.Root bind:open={confirmOpen}>
  <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
    <AlertDialog.Header>
      <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
        Sign this app out?
      </AlertDialog.Title>
      <AlertDialog.Description class={DIALOG_DESCRIPTION_CLASS}>
        {selected === null ? "This app" : nameOf(selected)} will be signed out at once and will need to
        be approved again to reach your vaults.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel
        disabled={revoke.isPending}
        class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]"
      >
        keep signed in
      </AlertDialog.Cancel>
      <AlertDialog.Action
        disabled={revoke.isPending}
        onclick={(event) => {
          event.preventDefault();
          void confirmRevoke();
        }}
        class={DESTRUCTIVE_ACTION_CLASS}
      >
        {revoke.isPending ? "signing out…" : "sign out"}
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
