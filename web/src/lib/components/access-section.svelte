<script lang="ts">
  import type { AccessEntry, Uuid } from "@great-minds/domain";
  import { errorMessage } from "@great-minds/client";
  import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import { auth } from "#lib/auth.svelte.ts";
  import { SETTINGS_EMPTY_CLASS, SETTINGS_LIST_CLASS } from "#lib/control-styles.ts";
  import { formatShortDate } from "#lib/utils.ts";

  const queryClient = useQueryClient();
  const accessQuery = createQuery(() => ({
    queryKey: ["access"],
    queryFn: () => run(api.auth.listAccess()),
  }));
  const decide = createMutation(() => ({
    mutationFn: ({ id, access }: { id: Uuid; access: "granted" | "denied" }) =>
      run(api.auth.decideAccess({ params: { id }, payload: { access } })),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["access"] }),
  }));

  const entries = $derived(accessQuery.data ?? []);
  const nameOf = (entry: AccessEntry) => entry.name ?? entry.email ?? "Someone";
  const stateText = (entry: AccessEntry) =>
    entry.access === "pending"
      ? `asked ${formatShortDate(entry.requested_at)}`
      : entry.access === "granted"
        ? "has access"
        : "removed";
</script>

<SettingsSection title="People">
  {#if accessQuery.isError}
    <p class={SETTINGS_EMPTY_CLASS}>{errorMessage(accessQuery.error, "Couldn't load people.")}</p>
  {:else if entries.length === 0}
    <p class={SETTINGS_EMPTY_CLASS}>no one has signed in yet</p>
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each entries as entry (entry.id)}
        <li class="flex items-center gap-4 py-3">
          <span class="min-w-0 flex-1">
            <span class="block truncate font-serif text-[length:var(--text-small)] text-warm">
              {nameOf(entry)}
            </span>
            <span
              class="mt-0.5 block truncate font-mono text-[length:var(--text-chrome)] tracking-[0.04em] text-warm-ghost"
            >
              {[entry.name !== null ? entry.email : null, stateText(entry)]
                .filter((part) => part !== null)
                .join(" · ")}
            </span>
          </span>
          {#if entry.access !== "granted"}
            <button
              type="button"
              disabled={decide.isPending}
              onclick={() => decide.mutate({ id: entry.id, access: "granted" })}
              class="min-h-8 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-gold hover:text-gold-hover disabled:opacity-45"
            >
              let in
            </button>
          {/if}
          {#if entry.access !== "denied" && entry.user_id !== auth.userId}
            <button
              type="button"
              disabled={decide.isPending}
              onclick={() => decide.mutate({ id: entry.id, access: "denied" })}
              class="min-h-8 font-mono text-[length:var(--text-chrome)] tracking-[0.08em] text-red-400/80 hover:text-red-400 disabled:opacity-45"
            >
              {entry.access === "pending" ? "decline" : "remove"}
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if decide.isError}
    <p class="mt-2 font-mono text-[length:var(--text-chrome)] text-destructive">
      {errorMessage(decide.error, "That didn't work.")}
    </p>
  {/if}
</SettingsSection>
