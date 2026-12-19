<script lang="ts">
  import { goto } from "$app/navigation";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import Plus from "@lucide/svelte/icons/plus";

  import AccessSection from "#lib/components/access-section.svelte";
  import ApiKeysSection from "#lib/components/api-keys-section.svelte";
  import BrowsersSection from "#lib/components/browsers-section.svelte";
  import ConnectedAppsSection from "#lib/components/connected-apps-section.svelte";
  import PageHeader from "#lib/components/page-header.svelte";
  import PasskeysSection from "#lib/components/passkeys-section.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import {
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import { useMe } from "#lib/hooks/use-me.svelte.ts";
  import { useSignInMethods } from "#lib/hooks/use-sign-in-methods.svelte.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";
  import { formatShortDate } from "#lib/utils.ts";

  const vaults = useVaults();
  const list = $derived(vaults.data ?? []);
  // Admin rights can change while this account is already signed in.
  const me = useMe({ refreshOnMount: true });
  const methods = useSignInMethods();
  const ownedVaults = $derived(
    vaults.isError ? null : vaults.data?.filter((vault) => vault.owner_id === auth.userId),
  );
</script>

<svelte:head>
  <title>Settings | Great Minds</title>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden">
  <PageHeader />

  <main class="min-h-0 flex-1 overflow-y-scroll">
    <div
      class="mx-auto flex max-w-[640px] flex-col gap-[26px] px-4 pt-6 pb-24 sm:gap-9 sm:px-10 sm:pt-10"
    >
      <h1 class="editorial-title -mb-1.5">Settings</h1>
      <SettingsSection title="Vaults" loading={vaults.isLoading || methods.isLoading}>
        {#snippet action()}
          <Button
            variant="ghost"
            onclick={() => void goto("/vaults/new")}
            class={SETTINGS_ACTION_CLASS}
          >
            <Plus class="size-3" />
            New vault
          </Button>
        {/snippet}

        {#if vaults.isPending}
          <div class="space-y-1">
            <Skeleton class="h-10 w-full bg-ink-raised" />
            <Skeleton class="h-10 w-full bg-ink-raised" />
          </div>
        {:else if vaults.isError}
          <ErrorState message="Couldn't load your vaults." onRetry={() => void vaults.refetch()} />
        {:else if list.length === 0}
          <p class={SETTINGS_EMPTY_CLASS}>No vaults yet</p>
        {:else}
          <ul class={SETTINGS_LIST_CLASS}>
            {#each list as vault (vault.id)}
              <li>
                <a
                  href={`/vaults/${vault.id}/settings`}
                  class="group flex min-h-[51px] w-full items-center justify-between gap-2.5 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-gold-dim"
                >
                  <span class="flex min-w-0 items-baseline gap-3">
                    <span
                      class="truncate font-serif text-[length:var(--text-small)] text-warm transition-colors group-hover:text-gold"
                    >
                      {vault.name}
                    </span>
                    {#if vault.id === activeVault.id}
                      <span
                        class="shrink-0 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-gold-muted"
                      >
                        current
                      </span>
                    {/if}
                  </span>
                  <span
                    class="flex shrink-0 items-center gap-2 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost group-hover:text-gold"
                  >
                    {formatShortDate(vault.created_at)}
                    <ChevronRight size={14} />
                  </span>
                </a>
              </li>
            {/each}
          </ul>
        {/if}
      </SettingsSection>

      {#if me.admin && methods.data?.oidc}
        <AccessSection {ownedVaults} />
      {/if}
      {#if !methods.isLoading && methods.data?.passkey !== false}
        <PasskeysSection />
      {/if}
      <BrowsersSection />
      <ConnectedAppsSection />
      <ApiKeysSection />
    </div>
  </main>
</div>
