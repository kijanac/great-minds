<script lang="ts">
  import { errorMessage } from "@great-minds/client";
  import type { Uuid, Vault } from "@great-minds/domain";
  import { createQueries } from "@tanstack/svelte-query";
  import { tick } from "svelte";

  import AddVaultMembership from "#lib/components/add-vault-membership.svelte";
  import MemberRow from "#lib/components/member-row.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import { useChangeMembership, vaultMembersQuery } from "#lib/hooks/use-vault-members.svelte.ts";

  const { userId, vaults }: { userId: Uuid; vaults: readonly Vault[] } = $props();
  const queries = createQueries(() => ({ queries: vaults.map(({ id }) => vaultMembersQuery(id)) }));
  const change = useChangeMembership();
  const loaded = $derived(
    vaults.flatMap((vault, index) => {
      const query = queries[index];
      if (!query?.isSuccess) return [];
      return [{ vault, member: query.data.find((member) => member.user_id === userId) }];
    }),
  );
  const assigned = $derived(
    loaded.flatMap(({ vault, member }) =>
      member === undefined ? [] : [{ vault, role: member.role }],
    ),
  );
  const available = $derived(
    loaded.flatMap(({ vault, member }) =>
      member === undefined ? [{ id: vault.id, label: vault.name }] : [],
    ),
  );
  const failed = $derived(queries.filter((query) => query.isError));
  let roster = $state<HTMLDivElement>();

  async function restoreFocus() {
    await tick();
    if (document.activeElement === document.body) roster?.focus({ preventScroll: true });
  }
</script>

<div bind:this={roster} tabindex="-1" role="group" aria-label="Vault access">
  {#if assigned.length > 0}
    <ul class="divide-y divide-ink-subtle">
      {#each assigned as { vault, role } (vault.id)}
        <MemberRow
          name={vault.name}
          {role}
          disabled={change.isPending}
          saving={change.isPending && change.variables.vaultId === vault.id
            ? change.variables.action
            : undefined}
          onChooseRole={(role) =>
            change.mutate({ vaultId: vault.id, userId, action: "change", role })}
          onRemove={() =>
            change.mutate(
              { vaultId: vault.id, userId, action: "remove" },
              { onSuccess: restoreFocus },
            )}
        />
      {/each}
    </ul>
  {/if}
  {#if failed.length > 0}
    <ErrorState
      message="Couldn’t load vault access."
      onRetry={() => {
        for (const query of failed) void query.refetch();
      }}
    />
  {:else if queries.some((query) => query.isPending)}
    <Skeleton class="h-9 w-full bg-ink-raised" />
  {/if}
  {#if available.length > 0}
    <AddVaultMembership
      choices={available}
      label="Add to vault"
      disabled={change.isPending}
      adding={change.isPending && change.variables.action === "add"}
      onAdd={(vaultId, role, reset) =>
        change.mutate(
          { vaultId, userId, action: "add", role },
          {
            onSuccess: () => {
              reset();
              void restoreFocus();
            },
          },
        )}
    />
  {:else if vaults.length === 0}
    <p class="font-mono text-chrome text-warm-ghost">No vaults you own.</p>
  {/if}
  {#if change.isError}
    <p role="alert" class="mt-2 text-small text-destructive">
      {errorMessage(change.error, "Couldn’t save vault access.")}
    </p>
  {/if}
</div>
