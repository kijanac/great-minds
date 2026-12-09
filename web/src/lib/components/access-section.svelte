<script lang="ts">
  import type { AccessEntry, Uuid, Vault } from "@great-minds/domain";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";

  import PersonVaults from "#lib/components/person-vaults.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import {
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { usePeople } from "#lib/hooks/use-people.svelte.ts";

  const {
    ownedVaults,
    provider = "your sign-in provider",
  }: {
    ownedVaults?: readonly Vault[] | null;
    provider?: string;
  } = $props();
  const { people, decisions } = usePeople();
  let expanded = $state<Uuid | null>(null);
  let removing = $state<Uuid | null>(null);
  const pending = $derived(new Map(decisions.pending.map(({ id, access }) => [id, access])));
  const nameOf = (entry: AccessEntry) => entry.name ?? entry.email ?? "Unnamed account";
</script>

{#snippet identity(entry: AccessEntry)}
  <span class="min-w-0 flex-1 break-words">
    <span class="block font-serif text-small text-warm">{nameOf(entry)}</span>
    {#if (entry.email !== null && entry.name !== null) || entry.user_id === auth.userId || entry.access === "denied"}
      <span class="mt-0.5 block font-mono text-chrome text-warm-ghost">
        {[
          entry.name === null ? null : entry.email,
          entry.user_id === auth.userId ? "you" : null,
          entry.access === "denied" ? "no server access" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    {/if}
  </span>
{/snippet}

<SettingsSection title="People">
  <p class="mb-3 text-small leading-relaxed text-warm-ghost">
    New people sign in with {provider} and wait for approval. Approval lets them sign in and use this
    server’s models, but doesn’t add them to a vault.
  </p>
  {#if people.isError}
    <ErrorState message="Couldn’t load people." onRetry={() => void people.refetch()} />
  {:else if people.isPending}
    <Skeleton class="h-10 w-full bg-ink-raised" />
  {:else if people.data.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>No one has signed in yet.</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each people.data as entry (entry.id)}
        {@const saving = pending.get(entry.id)}
        {@const open = expanded === entry.id}
        <li>
          {#if entry.access === "granted"}
            <button
              type="button"
              aria-expanded={open}
              onclick={() => {
                removing = null;
                expanded = open ? null : entry.id;
              }}
              class="flex w-full items-center gap-3 rounded-sm py-3 text-left hover:bg-ink-raised/40 focus-visible:ring-1 focus-visible:ring-gold-dim"
            >
              {@render identity(entry)}
              <ChevronRight class={`size-4 shrink-0 text-warm-ghost ${open ? "rotate-90" : ""}`} />
            </button>
            {#if open}
              <div class="mb-3 border-l border-ink-border pl-3">
                {#if entry.user_id === null}
                  <p class={SETTINGS_EMPTY_CLASS}>
                    They need to sign in again before you can share a vault with them.
                  </p>
                {:else if ownedVaults === undefined}
                  <Skeleton class="h-9 w-full bg-ink-raised" />
                {:else if ownedVaults === null}
                  <p class={SETTINGS_EMPTY_CLASS}>Your vaults couldn’t be loaded.</p>
                {:else}
                  {#key entry.user_id}<PersonVaults
                      userId={entry.user_id}
                      vaults={ownedVaults}
                    />{/key}
                {/if}
                {#if entry.user_id !== auth.userId}
                  {#if removing === entry.id}
                    <p class="mt-3 text-small text-warm-dim">
                      This signs {nameOf(entry)} out and blocks access to their vaults. Their vault roles
                      are kept.
                    </p>
                    <div class="mt-1 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={saving !== undefined}
                        onclick={() => decisions.apply({ id: entry.id, access: "denied" })}
                      >
                        {saving === "denied" ? "Removing…" : "Remove access"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={saving !== undefined}
                        onclick={() => (removing = null)}>Cancel</Button
                      >
                    </div>
                  {:else}
                    <Button
                      type="button"
                      variant="ghost"
                      class={`${SETTINGS_ACTION_CLASS} mt-2 text-destructive`}
                      onclick={() => (removing = entry.id)}>Remove server access</Button
                    >
                  {/if}
                {/if}
              </div>
            {/if}
          {:else}
            <div class="flex flex-wrap items-center gap-2 py-3">
              {@render identity(entry)}
              <Button
                type="button"
                variant="ghost"
                class={SETTINGS_ACTION_CLASS}
                disabled={saving !== undefined}
                onclick={() => {
                  expanded = entry.id;
                  decisions.apply({ id: entry.id, access: "granted" });
                }}>{saving === "granted" ? "Approving…" : "Approve"}</Button
              >
              {#if entry.access === "pending"}
                <Button
                  type="button"
                  variant="ghost"
                  class={SETTINGS_ACTION_CLASS}
                  disabled={saving !== undefined}
                  onclick={() => decisions.apply({ id: entry.id, access: "denied" })}
                >
                  {saving === "denied" ? "Declining…" : "Decline"}
                </Button>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if decisions.error}
    <p role="alert" class="mt-2 text-small text-destructive">{decisions.error}</p>
  {/if}
</SettingsSection>
