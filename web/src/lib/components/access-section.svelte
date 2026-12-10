<script lang="ts">
  import type { Uuid, Vault } from "@great-minds/domain";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";

  import PersonServerActions from "#lib/components/person-server-actions.svelte";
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
  import { type PeopleAction, usePeople } from "#lib/hooks/use-people.svelte.ts";

  const { ownedVaults }: { ownedVaults?: readonly Vault[] | null } = $props();
  const { people, changes } = usePeople();
  const listId = $props.id();
  let expanded = $state<Uuid | null>(null);
  const pending = $derived(new Map(changes.pending.map(({ id, action }) => [id, action])));
  const actionClass = `${SETTINGS_ACTION_CLASS} min-h-11 font-normal`;
  const progress = {
    approve: "Approving…",
    decline: "Declining…",
    "make-admin": "Making admin…",
    "remove-admin": "Removing admin…",
    "remove-access": "Removing…",
  } satisfies Record<PeopleAction, string>;

  function apply(id: Uuid, action: PeopleAction) {
    if (pending.has(id)) return;
    document.getElementById(`${listId}-${id}`)?.focus({ preventScroll: true });
    changes.apply({ id, action });
  }
</script>

<SettingsSection title="People">
  {#if people.isError}
    <ErrorState message="Couldn’t load people." onRetry={() => void people.refetch()} />
  {:else if people.isPending}
    <Skeleton class="h-10 w-full bg-ink-raised" />
  {:else if people.data.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>No sign-ins yet.</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each people.data as entry (entry.id)}
        {@const saving = pending.get(entry.id)}
        {@const open = expanded === entry.id}
        {@const status =
          !open && saving !== undefined
            ? progress[saving]
            : entry.access === "pending"
              ? "requested"
              : entry.access === "denied"
                ? "no access"
                : entry.admin
                  ? "admin"
                  : null}
        {@const id = `${listId}-${entry.id}`}
        {@const self = entry.user_id !== null && entry.user_id === auth.userId}
        <li>
          <button
            type="button"
            {id}
            aria-expanded={open}
            aria-controls={`${id}-details`}
            onclick={() => (expanded = open ? null : entry.id)}
            class="group flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-sm py-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-gold-dim"
          >
            <span class="min-w-0 flex-1 wrap-anywhere">
              <span class="block font-serif text-small text-warm group-hover:text-gold">
                {entry.name ?? entry.email ?? "Unnamed account"}
              </span>
              {#if (entry.name && entry.email) || self}
                <span class="block font-mono text-chrome text-warm-ghost">
                  {[entry.name ? entry.email : null, self ? "you" : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              {/if}
            </span>
            {#if status}
              <span class="shrink-0 font-mono text-chrome text-warm-ghost">{status}</span>
            {/if}
            <ChevronDown class={`size-3.5 shrink-0 text-warm-ghost ${open ? "rotate-180" : ""}`} />
          </button>
          <div id={`${id}-details`} hidden={!open} class="pb-2 pl-4">
            {#if open}
              {#if entry.access !== "granted"}
                <p class="font-mono text-chrome text-warm-ghost">Approval includes model access.</p>
                <div class="-ml-2 flex flex-wrap items-center gap-1">
                  <Button
                    variant="ghost"
                    class={`${actionClass} text-gold`}
                    disabled={saving !== undefined}
                    onclick={() => apply(entry.id, "approve")}
                  >
                    {saving === "approve" ? progress.approve : "Approve"}
                  </Button>
                  {#if entry.access === "pending"}
                    <Button
                      variant="ghost"
                      class={actionClass}
                      disabled={saving !== undefined}
                      onclick={() => apply(entry.id, "decline")}
                    >
                      {saving === "decline" ? progress.decline : "Decline"}
                    </Button>
                  {/if}
                </div>
              {:else}
                {#if entry.user_id === null}
                  <p class="font-mono text-chrome text-warm-ghost">
                    They need to sign in again before you can share a vault.
                  </p>
                {:else if ownedVaults === undefined}
                  <Skeleton class="h-9 w-full bg-ink-raised" />
                {:else if ownedVaults === null}
                  <p role="alert" class="font-mono text-chrome text-destructive">
                    Couldn’t load your vaults.
                  </p>
                {:else}
                  {#key entry.user_id}<PersonVaults
                      userId={entry.user_id}
                      vaults={ownedVaults}
                    />{/key}
                {/if}
                {#if !self}
                  <PersonServerActions
                    adminAction={entry.user_id === null
                      ? null
                      : entry.admin
                        ? "remove-admin"
                        : "make-admin"}
                    pending={saving === undefined
                      ? null
                      : { action: saving, message: progress[saving] }}
                    onChange={(action) => apply(entry.id, action)}
                  />
                {/if}
              {/if}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  {#if changes.error}
    <p role="alert" class="mt-2 text-small text-destructive">{changes.error}</p>
  {/if}
</SettingsSection>
