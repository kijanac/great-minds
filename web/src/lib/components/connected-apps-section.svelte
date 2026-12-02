<script lang="ts">
  import type { OAuthConnection } from "@great-minds/domain";
  import X from "@lucide/svelte/icons/x";
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { formatShortDate } from "#lib/utils.ts";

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

  const connections = $derived(connectionsQuery.data ?? []);

  const nameOf = (connection: OAuthConnection) =>
    connection.computer === null
      ? (connection.client_name ?? "An app")
      : `${connection.client_name ?? "An app"} on ${connection.computer}`;

  const accessOf = (connection: OAuthConnection) =>
    connection.can_change
      ? connection.can_ask
        ? "read, ask, change"
        : "read, change"
      : connection.can_ask
        ? "read, ask"
        : "read only";

  const useOf = (connection: OAuthConnection) =>
    connection.last_used_at === null
      ? `approved ${formatShortDate(connection.created_at)}, not used yet`
      : `last used ${formatShortDate(connection.last_used_at)}`;
</script>

<section class="mt-12">
  <h2
    class="mb-4 font-mono text-[length:var(--text-chrome)] tracking-[0.14em] text-gold-muted uppercase"
  >
    connected apps
  </h2>

  {#if connectionsQuery.isLoading && connections.length === 0}
    <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
      loading…
    </p>
  {:else if connections.length === 0}
    <p class="mb-4 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
      no apps signed in
    </p>
  {:else}
    <div class="mb-4 space-y-1">
      {#each connections as connection (connection.grant_id)}
        <div
          class="group flex items-center justify-between gap-3 rounded-sm px-3 py-2 hover:bg-ink-raised"
        >
          <div class="min-w-0">
            <div class="truncate text-[length:var(--text-small)] text-warm-dim">
              {nameOf(connection)}
            </div>
            <div class="truncate font-mono text-[length:var(--text-chrome)] text-warm-ghost">
              {accessOf(connection)} · {useOf(connection)}
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            onclick={() => revoke.mutate(connection.grant_id)}
            disabled={revoke.isPending}
            class="shrink-0 text-warm-ghost opacity-0 transition-opacity group-hover:opacity-100 hover:bg-transparent hover:text-red-400 focus-visible:opacity-100"
            aria-label={`revoke ${nameOf(connection)}`}
          >
            <X size={12} />
          </Button>
        </div>
      {/each}
    </div>
  {/if}
</section>
