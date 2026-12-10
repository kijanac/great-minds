<script lang="ts">
  import type { Uuid, Vault } from "@great-minds/domain";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import { tick } from "svelte";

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

  const { ownedVaults }: { ownedVaults?: readonly Vault[] | null } = $props();
  const { people, decisions } = usePeople();
  const listId = $props.id();
  let expanded = $state<Uuid | null>(null);
  let removing = $state(false);
  const pending = $derived(new Map(decisions.pending.map(({ id, access }) => [id, access])));
  const actionClass = `${SETTINGS_ACTION_CLASS} min-h-11 font-normal`;
  const focus = (id: string) => document.getElementById(id)?.focus({ preventScroll: true });

  function decide(id: Uuid, access: "granted" | "denied") {
    if (pending.has(id)) return;
    if (access === "granted") removing = false;
    focus(`${listId}-${id}`);
    decisions.apply({ id, access });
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
        {@const activity =
          saving === undefined || saving === entry.access
            ? null
            : saving === "granted"
              ? "Approving…"
              : entry.access === "pending"
                ? "Declining…"
                : "Removing…"}
        {@const status =
          !open && activity
            ? activity
            : entry.access === "pending"
              ? "requested"
              : entry.access === "denied"
                ? "no access"
                : null}
        {@const id = `${listId}-${entry.id}`}
        {@const self = entry.user_id !== null && entry.user_id === auth.userId}
        <li>
          <button
            type="button"
            {id}
            aria-expanded={open}
            aria-controls={`${id}-details`}
            onclick={() => {
              expanded = open ? null : entry.id;
              removing = false;
            }}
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
                    onclick={() => decide(entry.id, "granted")}
                  >
                    {saving === "granted" ? activity : "Approve"}
                  </Button>
                  {#if entry.access === "pending"}
                    <Button
                      variant="ghost"
                      class={actionClass}
                      disabled={saving !== undefined}
                      onclick={() => decide(entry.id, "denied")}
                    >
                      {saving === "denied" ? activity : "Decline"}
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
                  {#if removing}
                    <p class="mt-1 font-mono text-chrome text-warm-dim">
                      Signs them out. Vault roles are kept.
                    </p>
                  {/if}
                  <div class="-ml-2 flex flex-wrap items-center gap-1">
                    <Button
                      id={`${id}-remove`}
                      variant="ghost"
                      class={`${actionClass} ${removing ? "text-destructive hover:text-destructive" : ""}`}
                      disabled={saving !== undefined}
                      onclick={async () => {
                        if (removing) decide(entry.id, "denied");
                        else {
                          removing = true;
                          await tick();
                          focus(`${id}-cancel`);
                        }
                      }}
                    >
                      {saving === "denied"
                        ? activity
                        : removing
                          ? "Remove server access"
                          : "Remove server access…"}
                    </Button>
                    {#if removing}
                      <Button
                        id={`${id}-cancel`}
                        variant="ghost"
                        class={actionClass}
                        disabled={saving !== undefined}
                        onclick={() => {
                          removing = false;
                          focus(`${id}-remove`);
                        }}>Cancel</Button
                      >
                    {/if}
                  </div>
                {/if}
              {/if}
            {/if}
          </div>
        </li>
      {/each}
    </ul>
  {/if}
  {#if decisions.error}
    <p role="alert" class="mt-2 text-small text-destructive">{decisions.error}</p>
  {/if}
</SettingsSection>
