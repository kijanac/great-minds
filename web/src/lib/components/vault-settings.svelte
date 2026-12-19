<script lang="ts">
  import { goto } from "$app/navigation";
  import type { Uuid } from "@great-minds/domain";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { errorMessage } from "@great-minds/client";
  import {
    deleteVault,
    getVaultConfig,
    getVaultDetail,
    updateVaultConfig,
  } from "#lib/api/vaults.ts";
  import { switchVault, useRenameVault } from "#lib/hooks/use-vault.svelte.ts";
  import VaultTitle from "#lib/components/vault-title.svelte";
  import VaultMembersSection from "#lib/components/vault-members-section.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import ProposalsSection from "#lib/components/proposals-section.svelte";
  import { Alert, AlertDescription } from "#lib/components/ui/alert/index.ts";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import VaultConfigForm, {
    type VaultConfigFormSubmit,
  } from "#lib/components/vault-config-form.svelte";
  import {
    DIALOG_DESCRIPTION_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_FIELD_LABEL_CLASS,
  } from "#lib/control-styles.ts";

  const { vaultId }: { vaultId: Uuid } = $props();
  const queryClient = useQueryClient();

  let savePending = $state(false);
  let saveError = $state<string | null>(null);
  let deleteOpen = $state(false);
  let deleting = $state(false);
  let confirmation = $state("");
  let deleteError = $state<string | null>(null);

  const vault = createQuery(() => ({
    queryKey: ["vault", vaultId, "detail"],
    queryFn: () => getVaultDetail(vaultId),
  }));
  const rename = useRenameVault();
  const isOwner = $derived(vault.data?.role === "owner");
  const config = createQuery(() => ({
    queryKey: ["vault", vaultId, "config"],
    queryFn: () => getVaultConfig(vaultId),
  }));
  const loading = $derived(vault.isLoading || config.isLoading);

  async function saveConfig(data: VaultConfigFormSubmit) {
    savePending = true;
    saveError = null;
    try {
      await updateVaultConfig(vaultId, {
        thematic_hint: data.thematic_hint,
        guidance: data.guidance,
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
      {#key vaultId}<VaultMembersSection {vaultId} />{/key}
    {/if}

    {#if config.data}
      <SettingsSection title="Focus and guidance">
        {#if isOwner}
          <VaultConfigForm
            mode="edit"
            initialThematicHint={config.data.thematic_hint}
            initialGuidance={config.data.guidance}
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
          <p class={SETTINGS_FIELD_LABEL_CLASS}>editorial focus</p>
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
          {#if config.data.guidance}
            <p class="mt-8 {SETTINGS_FIELD_LABEL_CLASS}">guidance</p>
            <p
              class="font-serif text-[length:var(--text-body)] leading-relaxed whitespace-pre-wrap text-warm-dim"
            >
              {config.data.guidance}
            </p>
          {/if}
        {/if}
      </SettingsSection>
    {:else if config.isError}
      <SettingsSection title="Focus and guidance">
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
