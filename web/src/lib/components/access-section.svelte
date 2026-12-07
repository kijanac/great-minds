<script lang="ts">
  import type { AccessEntry, Uuid } from "@great-minds/domain";
  import { errorMessage } from "@great-minds/client";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import { createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import * as AlertDialog from "#lib/components/ui/alert-dialog/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.ts";
  import { usePendingChanges } from "#lib/hooks/use-pending-changes.svelte.ts";
  import { useSignInMethods } from "#lib/hooks/use-sign-in-methods.svelte.ts";
  import { auth } from "#lib/auth.svelte.ts";
  import {
    DESTRUCTIVE_ACTION_CLASS,
    DIALOG_DESCRIPTION_CLASS,
    MENU_ITEM_CLASS,
    POPOVER_SURFACE_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";

  const queryClient = useQueryClient();
  const accessQuery = createQuery(() => ({
    queryKey: ["access"],
    queryFn: () => run(api.auth.listAccess()),
  }));
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["access"] });
  const methods = useSignInMethods();
  const provider = $derived(methods.data?.oidc?.name ?? "their account");
  const nameOf = (entry: AccessEntry) => entry.name ?? entry.email ?? "Unnamed";
  const nameById = (id: Uuid) => {
    const entry = accessQuery.data?.find((candidate) => candidate.id === id);
    return entry === undefined ? "them" : nameOf(entry);
  };

  type Decision = { readonly id: Uuid; readonly access: "granted" | "denied" };
  const decisions = usePendingChanges<Decision>({
    name: "access-decision",
    save: ({ id, access }) => run(api.auth.decideAccess({ params: { id }, payload: { access } })),
    refresh,
    failure: ({ id, access }) =>
      access === "granted"
        ? `Couldn't approve ${nameById(id)}.`
        : `Couldn't remove ${nameById(id)}.`,
  });
  type RoleChange = { readonly id: Uuid; readonly admin: boolean };
  const roles = usePendingChanges<RoleChange>({
    name: "access-role",
    save: ({ id, admin }) => run(api.auth.setAccessRole({ params: { id }, payload: { admin } })),
    refresh,
    failure: ({ id }) => `Couldn't change ${nameById(id)}.`,
  });

  const entries = $derived.by(() => {
    const decided = new Map(decisions.pending.map(({ id, access }) => [id, access]));
    return (accessQuery.data ?? []).flatMap((entry) => {
      const access = decided.get(entry.id);
      if (access === "denied") return [];
      let next: AccessEntry = access === undefined ? entry : { ...entry, access };
      for (const change of roles.pending)
        if (change.id === entry.id) next = { ...next, admin: change.admin };
      return [next];
    });
  });
  const isSelf = (entry: AccessEntry) => entry.user_id !== null && entry.user_id === auth.userId;
  const requests = $derived(entries.filter((entry) => entry.access === "pending"));
  const people = $derived(
    entries
      .filter((entry) => entry.access === "granted")
      .toSorted(
        (left, right) =>
          Number(isSelf(right)) - Number(isSelf(left)) || nameOf(left).localeCompare(nameOf(right)),
      ),
  );
  const noteOf = (entry: AccessEntry) =>
    [isSelf(entry) ? "you" : null, entry.admin ? "admin" : null]
      .filter((part) => part !== null)
      .join(" · ");

  let removing = $state<AccessEntry | null>(null);
  let removeOpen = $state(false);
  const askRemove = (entry: AccessEntry) => {
    removing = entry;
    requestAnimationFrame(() => (removeOpen = true));
  };

  const ROW_ACTION_CLASS =
    "min-h-8 cursor-pointer rounded-sm font-mono text-[length:var(--text-chrome)] tracking-[0.08em] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-gold-dim";
</script>

{#snippet person(entry: AccessEntry, note: string)}
  <span class="min-w-0 flex-1">
    <span class="flex min-w-0 items-baseline gap-2.5">
      <span class="truncate font-serif text-[length:var(--text-small)] text-warm">
        {nameOf(entry)}
      </span>
      {#if note !== ""}
        <span
          class="shrink-0 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost"
        >
          {note}
        </span>
      {/if}
    </span>
    {#if entry.name !== null && entry.email !== null}
      <span
        class="mt-0.5 block truncate font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-warm-ghost"
      >
        {entry.email}
      </span>
    {/if}
  </span>
{/snippet}

<SettingsSection title="People">
  <p class="mb-3 max-w-[60ch] font-serif text-[length:var(--text-small)] text-pretty text-warm-dim">
    Who can use this server. New people sign in with {provider}, then wait here until you approve
    them.
  </p>
  {#if accessQuery.isError}
    <p class={SETTINGS_EMPTY_CLASS}>{errorMessage(accessQuery.error, "Couldn't load people.")}</p>
  {:else if accessQuery.isLoading}
    <p class={SETTINGS_EMPTY_CLASS}>loading…</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each requests as entry (entry.id)}
        <li class="flex min-h-14 items-center gap-4 py-2">
          {@render person(entry, "wants to join")}
          <button
            type="button"
            onclick={() => decisions.apply({ id: entry.id, access: "granted" })}
            class={`${ROW_ACTION_CLASS} text-gold hover:text-gold-hover`}
          >
            approve
          </button>
          <button
            type="button"
            onclick={() => decisions.apply({ id: entry.id, access: "denied" })}
            class={`${ROW_ACTION_CLASS} text-warm-ghost hover:text-red-400`}
          >
            decline
          </button>
        </li>
      {/each}
      {#each people as entry (entry.id)}
        {@const self = isSelf(entry)}
        <li class="flex min-h-14 items-center gap-3 py-2">
          {@render person(entry, noteOf(entry))}
          {#if !self}
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                {#snippet child({ props })}
                  <Button
                    {...props}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Change ${nameOf(entry)}`}
                    class="shrink-0 rounded-sm text-warm-ghost hover:bg-ink-raised hover:text-gold"
                  >
                    <Ellipsis size={15} />
                  </Button>
                {/snippet}
              </DropdownMenu.Trigger>
              <DropdownMenu.Content
                side="bottom"
                align="end"
                sideOffset={6}
                class={`w-auto min-w-0 p-1 ${POPOVER_SURFACE_CLASS}`}
              >
                <DropdownMenu.Item
                  onclick={() => roles.apply({ id: entry.id, admin: !entry.admin })}
                  class={`${MENU_ITEM_CLASS} cursor-pointer`}
                >
                  {entry.admin ? "remove as admin" : "make admin"}
                </DropdownMenu.Item>
                <DropdownMenu.Item
                  onclick={() => askRemove(entry)}
                  class={`${MENU_ITEM_CLASS} cursor-pointer text-red-400/90 hover:text-red-400 focus:text-red-400 data-highlighted:text-red-400`}
                >
                  remove
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if decisions.error ?? roles.error}
    <p role="alert" class="mt-2 font-mono text-[length:var(--text-chrome)] text-destructive">
      {decisions.error ?? roles.error}
    </p>
  {/if}
</SettingsSection>

<AlertDialog.Root bind:open={removeOpen}>
  <AlertDialog.Content class={POPOVER_SURFACE_CLASS}>
    <AlertDialog.Header>
      <AlertDialog.Title class="font-serif text-[length:var(--text-body)] text-warm">
        Remove {removing === null ? "this person" : nameOf(removing)}?
      </AlertDialog.Title>
      <AlertDialog.Description class={DIALOG_DESCRIPTION_CLASS}>
        They'll be signed out everywhere, and their API keys and connected apps will stop working.
        If they sign in again, they'll be back here waiting to join.
      </AlertDialog.Description>
    </AlertDialog.Header>
    <AlertDialog.Footer>
      <AlertDialog.Cancel class="font-mono text-[length:var(--text-chrome)] tracking-[0.08em]">
        cancel
      </AlertDialog.Cancel>
      <AlertDialog.Action
        onclick={() => {
          if (removing !== null) decisions.apply({ id: removing.id, access: "denied" });
          removeOpen = false;
        }}
        class={DESTRUCTIVE_ACTION_CLASS}
      >
        remove
      </AlertDialog.Action>
    </AlertDialog.Footer>
  </AlertDialog.Content>
</AlertDialog.Root>
