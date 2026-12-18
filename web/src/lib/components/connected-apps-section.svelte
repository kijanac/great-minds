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
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import {
    DESTRUCTIVE_ACTION_CLASS,
    DIALOG_DESCRIPTION_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_ACTION_CLASS,
    SETTINGS_FIELD_LABEL_CLASS,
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

<SettingsSection title="Connected apps" loading={connectionsQuery.isLoading}>
  {#snippet action()}
    <Button
      variant="ghost"
      onclick={() => (connecting = !connecting)}
      aria-expanded={connecting}
      class={SETTINGS_ACTION_CLASS}
    >
      {#if connecting}<X class="size-3" />close{:else}<Plus class="size-3" />connect an app{/if}
    </Button>
  {/snippet}

  {#if connecting}
    <div class="mb-6">
      <span class={SETTINGS_FIELD_LABEL_CLASS}>MCP server URL</span>
      <button
        type="button"
        onclick={() => void copyAddress()}
        aria-label="Copy address"
        class="group flex w-full items-center justify-between gap-3 rounded-sm border border-gold-dim px-3 py-2.5 text-left font-mono text-[length:var(--text-small)] text-warm outline-gold hover:border-gold focus-visible:outline-1"
      >
        <span class="min-w-0 break-all">{mcpAddress}</span>
        <span class="shrink-0 text-warm-ghost group-hover:text-gold">
          {#if copied}<Check size={14} />{:else}<Copy size={14} />{/if}
        </span>
      </button>
    </div>
  {/if}

  {#if connectionsQuery.isLoading && connections.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>Loading…</p>
  {:else if connectionsQuery.isLoadingError}
    <ErrorState
      message="Couldn’t load connected apps."
      onRetry={() => void connectionsQuery.refetch()}
    />
  {:else if connections.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>No apps signed in</p>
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
