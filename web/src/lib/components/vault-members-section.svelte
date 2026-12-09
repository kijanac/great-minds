<script lang="ts">
  import { errorMessage } from "@great-minds/client";
  import { Email, type Uuid } from "@great-minds/domain";
  import { createQuery } from "@tanstack/svelte-query";
  import { Option, Schema } from "effect";
  import Plus from "@lucide/svelte/icons/plus";

  import AddVaultMembership from "#lib/components/add-vault-membership.svelte";
  import MemberRow from "#lib/components/member-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import VaultOwnershipTransfer from "#lib/components/vault-ownership-transfer.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import {
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { useSignInMethods } from "#lib/hooks/use-sign-in-methods.svelte.ts";
  import {
    useChangeMembership,
    useMemberCandidates,
    useTransferOwnership,
    vaultMembersQuery,
  } from "#lib/hooks/use-vault-members.svelte.ts";

  const { vaultId }: { vaultId: Uuid } = $props();
  const methods = useSignInMethods();
  const managed = $derived(methods.data?.oidc != null);
  const members = createQuery(() => vaultMembersQuery(vaultId));
  const change = useChangeMembership();
  const transfer = useTransferOwnership(() => vaultId);
  const emailFrom = Schema.decodeUnknownOption(Email);
  let adding = $state(false);
  let address = $state("");
  let lookup = $state<Email>();
  const candidates = useMemberCandidates(
    () => vaultId,
    () => lookup,
    () => adding && (managed || lookup !== undefined),
  );
  const choices = $derived(
    (candidates.data ?? []).map((person) => ({
      id: person.user_id,
      label:
        person.name === undefined
          ? (person.email ?? "Unnamed account")
          : [person.name, person.email].filter(Boolean).join(" · "),
    })),
  );
</script>

<SettingsSection title="Members">
  {#snippet action()}
    <VaultOwnershipTransfer members={members.data ?? []} onTransfer={transfer} />
  {/snippet}
  {#if members.isError}
    <ErrorState message="Couldn’t load vault members." onRetry={() => void members.refetch()} />
  {:else if members.isPending}
    <Skeleton class="h-10 w-full bg-ink-raised" />
  {:else}
    <div class={`${SETTINGS_LIST_CLASS} mb-4`}>
      {#each members.data as member (member.user_id)}
        <MemberRow
          name={member.name ?? member.email ?? "Local account"}
          detail={member.name !== undefined ? (member.email ?? undefined) : undefined}
          role={member.role}
          disabled={change.isPending}
          saving={change.isPending &&
          change.variables.userId === member.user_id &&
          change.variables.action !== "add"
            ? change.variables.action
            : undefined}
          onChangeRole={(role) =>
            change.mutate({ vaultId, userId: member.user_id, action: "change", role })}
          onRemove={() => change.mutate({ vaultId, userId: member.user_id, action: "remove" })}
        />
      {/each}
    </div>
    {#if adding}
      {#if methods.isError}
        <ErrorState
          message="Couldn’t load sign-in settings."
          onRetry={() => void methods.refetch()}
        />
      {:else if methods.isPending}
        <Skeleton class="h-9 w-full bg-ink-raised" />
      {:else}
        {#if !managed}
          <form
            class="mb-2 flex gap-2"
            onsubmit={(event) => {
              event.preventDefault();
              lookup = Option.getOrUndefined(emailFrom(address.trim().toLowerCase()));
            }}
          >
            <Input
              type="email"
              required
              bind:value={address}
              aria-label="Find an existing account by email"
              placeholder="Their account email"
              class="h-9 min-w-0 font-mono text-chrome"
            />
            <Button type="submit" size="sm" variant="outline" class="font-mono text-chrome"
              >Find person</Button
            >
          </form>
        {/if}
        {#if candidates.isError}
          <ErrorState message="Couldn’t load people." onRetry={() => void candidates.refetch()} />
        {:else if candidates.isLoading}
          <Skeleton class="h-9 w-full bg-ink-raised" />
        {:else if choices.length > 0}
          <AddVaultMembership
            {choices}
            label="Person"
            disabled={change.isPending}
            adding={change.isPending && change.variables.action === "add"}
            onAdd={(userId, role) =>
              change.mutate(
                { vaultId, userId, action: "add", role },
                { onSuccess: () => (adding = false) },
              )}
          />
        {:else if managed || lookup !== undefined}
          <p class={SETTINGS_EMPTY_CLASS}>
            {managed
              ? "No one else with server access to add."
              : "No account to add with that email."}
          </p>
        {/if}
      {/if}
      <Button
        variant="ghost"
        class={SETTINGS_ACTION_CLASS}
        disabled={change.isPending}
        onclick={() => (adding = false)}>Cancel</Button
      >
    {:else}
      <Button
        variant="ghost"
        class={SETTINGS_ACTION_CLASS}
        disabled={change.isPending}
        onclick={() => (adding = true)}
      >
        <Plus class="size-3" /> Add person
      </Button>
    {/if}
  {/if}
  {#if change.isError}
    <p role="alert" class="mt-2 text-small text-destructive">
      {errorMessage(change.error, "Couldn’t save this membership.")}
    </p>
  {/if}
</SettingsSection>
