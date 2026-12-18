<script lang="ts">
  import { errorMessage } from "@great-minds/client";
  import { Email, type Uuid } from "@great-minds/domain";
  import Plus from "@lucide/svelte/icons/plus";
  import X from "@lucide/svelte/icons/x";
  import { createQuery } from "@tanstack/svelte-query";
  import { Option, Schema } from "effect";
  import { tick } from "svelte";

  import AddVaultMembership from "#lib/components/add-vault-membership.svelte";
  import MemberRow from "#lib/components/member-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import VaultOwnershipTransfer from "#lib/components/vault-ownership-transfer.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import { SETTINGS_ACTION_CLASS, SETTINGS_LIST_CLASS } from "#lib/control-styles.ts";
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
  const emailId = $props.id();
  let browse = $state(false);
  let findByEmail = $state(false);
  let address = $state("");
  let lookup = $state<Email>();
  let roster = $state<HTMLUListElement>();
  const candidates = useMemberCandidates(
    () => vaultId,
    () => lookup,
    () => (managed ? browse : lookup !== undefined),
  );
  const choices = $derived(
    (candidates.data ?? []).map((person) => ({
      id: person.user_id,
      label: person.name ?? person.email ?? "Unnamed account",
      detail: person.name ? (person.email ?? undefined) : undefined,
    })),
  );
  const adding = $derived(change.isPending && change.variables.action === "add");

  async function restoreFocus() {
    await tick();
    if (document.activeElement === document.body) roster?.focus({ preventScroll: true });
  }

  function closeLookup() {
    findByEmail = false;
    address = "";
    lookup = undefined;
    void restoreFocus();
  }
</script>

<SettingsSection title="Members" loading={members.isLoading || methods.isLoading}>
  {#snippet action()}
    {#if members.data?.some((member) => member.role !== "owner")}
      <VaultOwnershipTransfer members={members.data} onTransfer={transfer} />
    {/if}
  {/snippet}
  {#if members.isError}
    <ErrorState message="Couldn’t load vault members." onRetry={() => void members.refetch()} />
  {:else if members.isPending}
    <Skeleton class="h-10 w-full bg-ink-raised" />
  {:else}
    <ul bind:this={roster} tabindex="-1" aria-label="Members" class={SETTINGS_LIST_CLASS}>
      {#each members.data as member (member.user_id)}
        <MemberRow
          name={member.name ?? member.email ?? "Local account"}
          detail={member.name ? (member.email ?? undefined) : undefined}
          role={member.role}
          disabled={change.isPending}
          saving={change.isPending && change.variables.userId === member.user_id
            ? change.variables.action
            : undefined}
          onChooseRole={(role) =>
            change.mutate({ vaultId, userId: member.user_id, action: "change", role })}
          onRemove={() =>
            change.mutate(
              { vaultId, userId: member.user_id, action: "remove" },
              { onSuccess: restoreFocus },
            )}
        />
      {/each}
    </ul>
    {#if methods.isError}
      <ErrorState
        message="Couldn’t load sign-in settings."
        onRetry={() => void methods.refetch()}
      />
    {:else if methods.isPending}
      <Skeleton class="mt-2 h-7 w-28 bg-ink-raised" />
    {:else if managed}
      <AddVaultMembership
        {choices}
        label="Add person"
        disabled={change.isPending}
        {adding}
        loading={candidates.isPending || (candidates.isFetching && candidates.data === undefined)}
        onOpen={() => (browse = true)}
        onRetry={candidates.isError ? () => void candidates.refetch() : undefined}
        onAdd={(userId, role, reset) =>
          change.mutate({ vaultId, userId, action: "add", role }, { onSuccess: reset })}
      />
    {:else if findByEmail}
      <form
        class="mt-2 flex flex-wrap items-end gap-x-2 gap-y-1"
        onsubmit={(event) => {
          event.preventDefault();
          lookup = Option.getOrUndefined(emailFrom(address.trim().toLowerCase()));
        }}
      >
        <label for={emailId} class="min-w-32 flex-1 font-mono text-chrome text-warm-ghost">
          Account email
          <Input
            id={emailId}
            type="email"
            required
            bind:value={address}
            disabled={change.isPending}
            oninput={() => (lookup = undefined)}
            class="mt-1 h-11 min-w-0 font-mono text-small"
          />
        </label>
        <Button
          type="submit"
          variant="ghost"
          class={SETTINGS_ACTION_CLASS}
          disabled={candidates.isFetching || change.isPending}
        >
          {candidates.isFetching ? "Finding…" : "Find"}
        </Button>
        <Button
          variant="ghost"
          class={`${SETTINGS_ACTION_CLASS} w-11`}
          aria-label="Close account lookup"
          disabled={change.isPending}
          onclick={closeLookup}
        >
          <X class="size-3.5" />
        </Button>
      </form>
      {#if candidates.isError}
        <ErrorState
          message="Couldn’t find the account."
          onRetry={() => void candidates.refetch()}
        />
      {:else if choices[0]}
        {@const person = choices[0]}
        <ul aria-label="Matching account">
          <MemberRow
            name={person.label}
            detail={person.detail}
            disabled={change.isPending}
            saving={adding ? "add" : undefined}
            onChooseRole={(role) =>
              change.mutate(
                { vaultId, userId: person.id, action: "add", role },
                { onSuccess: closeLookup },
              )}
          />
        </ul>
      {:else if lookup && candidates.isSuccess}
        <p class="py-2 font-mono text-chrome text-warm-ghost">No account to add with that email.</p>
      {/if}
    {:else}
      <Button
        variant="ghost"
        class={`${SETTINGS_ACTION_CLASS} -ml-2`}
        disabled={change.isPending}
        onclick={async () => {
          findByEmail = true;
          await tick();
          document.getElementById(emailId)?.focus();
        }}
      >
        <Plus class="size-3" /> Add person
      </Button>
    {/if}
  {/if}
  {#if change.isError}
    <p role="alert" class="mt-2 text-small text-destructive">
      {errorMessage(change.error, "Couldn’t save vault access.")}
    </p>
  {/if}
</SettingsSection>
