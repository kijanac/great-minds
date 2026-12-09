<script lang="ts">
  import { errorMessage } from "@great-minds/client";
  import type { Uuid, Vault } from "@great-minds/domain";
  import { createQueries } from "@tanstack/svelte-query";

  import AddVaultMembership from "#lib/components/add-vault-membership.svelte";
  import MemberRow from "#lib/components/member-row.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import { SETTINGS_EMPTY_CLASS } from "#lib/control-styles.ts";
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
</script>

<p class="mb-1 font-mono text-chrome tracking-[0.06em] text-warm-ghost">Vault access</p>
{#if assigned.length > 0}
  <div class="mb-2 divide-y divide-ink-subtle border-y border-ink-subtle">
    {#each assigned as { vault, role } (vault.id)}
      <MemberRow
        name={vault.name}
        {role}
        disabled={change.isPending}
        saving={change.isPending &&
        change.variables.vaultId === vault.id &&
        change.variables.action !== "add"
          ? change.variables.action
          : undefined}
        onChangeRole={(role) =>
          change.mutate({ vaultId: vault.id, userId, action: "change", role })}
        onRemove={() => change.mutate({ vaultId: vault.id, userId, action: "remove" })}
      />
    {/each}
  </div>
{/if}
{#if failed.length > 0}
  <ErrorState
    message="Couldn’t load some vault memberships."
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
    label="Vault"
    disabled={change.isPending}
    adding={change.isPending && change.variables.action === "add"}
    onAdd={(vaultId, role) => change.mutate({ vaultId, userId, action: "add", role })}
  />
{:else if vaults.length === 0}
  <p class={SETTINGS_EMPTY_CLASS}>You don’t own any vaults.</p>
{/if}
{#if change.isError}
  <p role="alert" class="mt-2 text-small text-destructive">
    {errorMessage(change.error, "Couldn’t save this membership.")}
  </p>
{/if}
