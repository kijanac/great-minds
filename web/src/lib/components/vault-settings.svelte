<script lang="ts">
  import { goto } from "$app/navigation";
  import type { AssignableMemberRole, Uuid } from "@great-minds/domain";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { errorMessage } from "@great-minds/client";
  import {
    assignableRoles,
    deleteVault,
    getVaultConfig,
    inviteMember,
    isAssignableRole,
    listMembers,
    removeMember,
    transferOwnership,
    updateMemberRole,
    updateVaultConfig,
  } from "#lib/api/vaults.ts";
  import { usePendingChanges } from "#lib/hooks/use-pending-changes.svelte.ts";
  import { switchVault, useRenameVault, useVaultDetail } from "#lib/hooks/use-vault.svelte.ts";
  import VaultTitle from "#lib/components/vault-title.svelte";
  import VaultOwnershipTransfer from "#lib/components/vault-ownership-transfer.svelte";
  import MemberRow from "#lib/components/member-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import ProposalsSection from "#lib/components/proposals-section.svelte";
  import { Alert, AlertDescription } from "#lib/components/ui/alert/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import * as Select from "#lib/components/ui/select/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import VaultConfigForm, {
    type VaultConfigFormSubmit,
  } from "#lib/components/vault-config-form.svelte";
  import {
    DIALOG_DESCRIPTION_CLASS,
    POPOVER_SURFACE_CLASS,
    SELECT_CONTENT_CLASS,
    SELECT_ITEM_CLASS,
  } from "#lib/control-styles.ts";

  const { vaultId }: { vaultId: Uuid } = $props();
  const queryClient = useQueryClient();

  let email = $state("");
  let inviteRole = $state<AssignableMemberRole>("editor");
  let invitePending = $state(false);
  let membersError = $state<string | null>(null);
  let savePending = $state(false);
  let saveError = $state<string | null>(null);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let confirmation = $state("");
  let deleteError = $state<string | null>(null);

  const vault = useVaultDetail(() => vaultId);
  const rename = useRenameVault();
  const isOwner = $derived(vault.data?.role === "owner");
  const members = createQuery(() => ({
    queryKey: ["vault", vaultId, "members"],
    queryFn: () => listMembers(vaultId),
    enabled: isOwner,
  }));
  const config = createQuery(() => ({
    queryKey: ["vault", vaultId, "config"],
    queryFn: () => getVaultConfig(vaultId),
  }));
  const loading = $derived(vault.isLoading || members.isLoading || config.isLoading);

  function refreshMembers(id: Uuid = vaultId) {
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ["vault", id, "members"] }),
      queryClient.invalidateQueries({ queryKey: ["vault", id, "detail"] }),
    ]);
  }

  type MemberChange = {
    readonly vaultId: Uuid;
    readonly memberId: Uuid;
    readonly role: AssignableMemberRole | "removed";
  };
  const memberChanges = usePendingChanges<MemberChange>({
    name: "member-change",
    save: (change) =>
      change.role === "removed"
        ? removeMember(change.vaultId, change.memberId)
        : updateMemberRole(change.vaultId, change.memberId, change.role),
    refresh: (change) => refreshMembers(change.vaultId),
    failure: (change) =>
      change.role === "removed" ? "Couldn’t remove this member." : "Couldn’t change this role.",
  });
  const shownMembers = $derived.by(() => {
    const latest = new Map(
      memberChanges.pending
        .filter((change) => change.vaultId === vaultId)
        .map((change) => [change.memberId, change.role]),
    );
    return (members.data ?? []).flatMap((member) => {
      const role = latest.get(member.user_id);
      if (role === undefined) return [member];
      return role === "removed" ? [] : [{ ...member, role }];
    });
  });

  const changeMember = (memberId: Uuid, role: MemberChange["role"]) => {
    membersError = null;
    memberChanges.apply({ vaultId, memberId, role });
  };
  const membersProblem = $derived(membersError ?? memberChanges.error);

  async function submitInvite(event: SubmitEvent) {
    event.preventDefault();
    const address = email.trim();
    if (!address || invitePending) return;
    invitePending = true;
    membersError = null;
    try {
      await inviteMember(vaultId, address, inviteRole);
      email = "";
      await refreshMembers();
    } catch (error) {
      membersError = errorMessage(error, "Couldn’t send this invite.");
    } finally {
      invitePending = false;
    }
  }

  async function saveConfig(data: VaultConfigFormSubmit) {
    savePending = true;
    saveError = null;
    try {
      await updateVaultConfig(vaultId, {
        thematic_hint: data.thematic_hint,
        answer_instructions: data.answer_instructions,
      });
      await queryClient.invalidateQueries({
        queryKey: ["vault", vaultId, "config"],
      });
    } catch (error) {
      saveError = errorMessage(error, "Couldn’t save these settings.");
    } finally {
      savePending = false;
    }
  }

  async function transfer(memberId: Uuid) {
    await transferOwnership(vaultId, memberId);
    await refreshMembers();
    await queryClient.invalidateQueries({ queryKey: ["vaults"] });
  }

  async function confirmDelete() {
    if (confirmation !== "delete" || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      await deleteVault(vaultId);
      deleteOpen = false;
      confirmation = "";
      await goto("/", { replace: true });
    } catch (error) {
      deleteError = errorMessage(error, "Failed to delete vault.");
    } finally {
      deleting = false;
    }
  }
</script>

{#if vault.isError}
  <ErrorState
    message={errorMessage(vault.error, "Couldn’t load this vault.")}
    onRetry={() => void vault.refetch()}
  />
{:else if loading || !vault.data}
  <div class="space-y-6">
    <div class="space-y-2">
      <Skeleton class="h-9 w-48 bg-ink-raised" />
      <Skeleton class="h-4 w-36 bg-ink-raised" />
    </div>
    <div class="space-y-3">
      <Skeleton class="h-4 w-24 bg-ink-raised" />
      <Skeleton class="h-10 w-full bg-ink-raised" />
      <Skeleton class="h-10 w-5/6 bg-ink-raised" />
    </div>
  </div>
{:else}
  <VaultTitle
    name={vault.data.name}
    editable={isOwner}
    onRename={(name) => rename.mutateAsync({ vaultId, name })}
  />
  <div class="mb-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
    <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
      {vault.data.article_count} articles · {vault.data.member_count} member{vault.data
        .member_count !== 1
        ? "s"
        : ""} · {vault.data.role}
    </p>
    <Button
      variant="ghost"
      onclick={() => {
        switchVault(vaultId);
        void goto("/attention");
      }}
      class="h-auto rounded-sm px-0 py-2 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-gold-muted hover:bg-transparent hover:text-gold"
    >
      needs attention →
    </Button>
  </div>

  <div class="flex flex-col gap-14">
    {#if isOwner}
      <SettingsSection title="Members">
        {#snippet action()}
          <VaultOwnershipTransfer members={shownMembers} onTransfer={transfer} />
        {/snippet}
        <div class="mb-4 divide-y divide-ink-subtle border-y border-ink-subtle">
          {#each shownMembers as member (member.user_id)}
            <MemberRow
              {member}
              onChangeRole={(role) => changeMember(member.user_id, role)}
              onRemove={() => changeMember(member.user_id, "removed")}
            />
          {/each}
        </div>

        <form onsubmit={submitInvite} class="flex items-center gap-3">
          <Input
            type="email"
            bind:value={email}
            placeholder="invite by email"
            disabled={invitePending}
            class="h-8 rounded-sm border-ink-border bg-transparent px-3 font-mono text-[length:var(--text-small)] text-warm caret-gold placeholder:text-warm-ghost focus-visible:border-gold-dim focus-visible:ring-0 dark:bg-transparent"
          />
          <Select.Root
            type="single"
            value={inviteRole}
            onValueChange={(role) => {
              if (isAssignableRole(role)) inviteRole = role;
            }}
          >
            <Select.Trigger
              size="sm"
              class="h-8 w-24 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost"
            >
              {inviteRole}
            </Select.Trigger>
            <Select.Content class={SELECT_CONTENT_CLASS}>
              {#each assignableRoles as role (role)}
                <Select.Item value={role} label={role} class={SELECT_ITEM_CLASS}>
                  {role}
                </Select.Item>
              {/each}
            </Select.Content>
          </Select.Root>
          <span class="shrink-0 font-mono text-[length:var(--text-chrome)] text-warm-ghost">
            ↵
          </span>
        </form>
        {#if membersProblem}
          <Alert
            variant="destructive"
            class="mt-3 rounded-sm border-destructive/30 bg-destructive/5"
          >
            <AlertDescription
              class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-destructive"
            >
              {membersProblem}
            </AlertDescription>
          </Alert>
        {/if}
      </SettingsSection>
    {/if}

    {#if config.data}
      <SettingsSection title="Focus and answers">
        {#if isOwner}
          <VaultConfigForm
            mode="edit"
            initialThematicHint={config.data.thematic_hint}
            initialAnswerInstructions={config.data.answer_instructions}
            submitting={savePending}
            onSubmit={saveConfig}
            submitLabel="save changes"
          />
          {#if saveError}
            <p role="alert" class="mt-3 text-small whitespace-pre-wrap text-red-400/90">
              {saveError}
            </p>
          {/if}
        {:else}
          {#if config.data.thematic_hint}
            <p
              class="font-serif text-[length:var(--text-body)] leading-relaxed whitespace-pre-wrap text-warm-dim"
            >
              {config.data.thematic_hint}
            </p>
          {:else}
            <p class="font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost">
              default framing
            </p>
          {/if}
          {#if config.data.answer_instructions}
            <p
              class="mt-4 font-serif text-[length:var(--text-body)] leading-relaxed whitespace-pre-wrap text-warm-dim"
            >
              {config.data.answer_instructions}
            </p>
          {/if}
        {/if}
      </SettingsSection>
    {:else if config.isError}
      <SettingsSection title="Focus and answers">
        <p role="alert" class="text-small whitespace-pre-wrap text-red-400/90">
          {errorMessage(config.error, "Couldn’t load this vault’s settings.")}
        </p>
      </SettingsSection>
    {/if}

    <ProposalsSection {vaultId} role={vault.data.role} />
    {#if isOwner}
      <SettingsSection title="Delete vault">
        <p class="mb-4 text-[length:var(--text-small)] leading-relaxed text-warm-ghost">
          Permanently delete this vault and all its documents and articles for everyone in the
          vault. Members keep their own conversations, read only. This cannot be undone.
        </p>

        <AlertDialog.Root bind:open={deleteOpen}>
          <AlertDialog.Trigger>
            {#snippet child({ props })}
              <Button
                {...props}
                variant="destructive"
                class="h-auto rounded-sm border-destructive/60 px-3 py-2 font-mono text-[length:var(--text-chrome)] tracking-[0.06em]"
              >
                delete vault
              </Button>
            {/snippet}
          </AlertDialog.Trigger>
          <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
            <AlertDialog.Header>
              <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
                Delete this vault?
              </AlertDialog.Title>
              <AlertDialog.Description class={DIALOG_DESCRIPTION_CLASS}>
                This permanently deletes all documents and articles for everyone in the vault.
                Members keep their own conversations, read only. This cannot be undone. Type
                <span class="text-destructive">delete</span> to confirm.
              </AlertDialog.Description>
            </AlertDialog.Header>
            <div class="space-y-2">
              <Input
                bind:value={confirmation}
                autofocus
                disabled={deleting}
                onkeydown={(event) => {
                  if (event.key === "Enter" && confirmation === "delete" && !deleting) {
                    event.preventDefault();
                    void confirmDelete();
                  }
                }}
                class="h-8 rounded-sm border-destructive/60 bg-transparent px-3 font-mono text-[length:var(--text-small)] text-destructive caret-destructive placeholder:text-interactive-dim focus-visible:border-destructive focus-visible:ring-0 dark:bg-transparent"
                placeholder="delete"
              />
              {#if deleteError}
                <Alert
                  variant="destructive"
                  class="rounded-sm border-destructive/30 bg-destructive/5"
                >
                  <AlertDescription
                    class="font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-destructive"
                  >
                    {deleteError}
                  </AlertDescription>
                </Alert>
              {/if}
            </div>
            <AlertDialog.Footer>
              <AlertDialog.Cancel
                disabled={deleting}
                class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]"
              >
                cancel
              </AlertDialog.Cancel>
              <AlertDialog.Action
                disabled={deleting || confirmation !== "delete"}
                onclick={(event) => {
                  event.preventDefault();
                  void confirmDelete();
                }}
                class="border border-destructive/60 bg-destructive/10 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-destructive hover:bg-destructive/20 disabled:opacity-40"
              >
                {deleting ? "deleting…" : "delete vault"}
              </AlertDialog.Action>
            </AlertDialog.Footer>
          </AlertDialog.Content>
        </AlertDialog.Root>
      </SettingsSection>
    {/if}
  </div>
{/if}
