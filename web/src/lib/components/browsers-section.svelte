<script lang="ts">
  import type { WebSession } from "@great-minds/domain";
  import { createQuery } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import AccessRow from "#lib/components/access-row.svelte";
  import SettingsSection from "#lib/components/settings-section.svelte";
  import SignOutDialog, { type SignOutTarget } from "#lib/components/sign-out-dialog.svelte";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Button } from "#lib/components/ui/button/index.ts";
  import {
    SETTINGS_ACTION_CLASS,
    SETTINGS_EMPTY_CLASS,
    SETTINGS_LIST_CLASS,
  } from "#lib/control-styles.ts";
  import { formatShortDate } from "#lib/utils.ts";

  const sessionsQuery = createQuery(() => ({
    queryKey: ["web-sessions"],
    queryFn: () => run(api.auth.listWebSessions()),
  }));

  let target = $state<SignOutTarget | null>(null);

  const sessions = $derived(sessionsQuery.data?.sessions ?? []);
  const others = $derived(sessions.filter((session) => !session.current).length);

  const summaryOf = (session: WebSession) =>
    session.current ? "This browser" : `Last used ${formatShortDate(session.last_used_at)}`;
</script>

<SettingsSection title="Signed-in browsers" loading={sessionsQuery.isLoading}>
  {#snippet action()}
    {#if others > 0}
      <Button
        variant="ghost"
        onclick={() => (target = { kind: "others" })}
        class={SETTINGS_ACTION_CLASS}
      >
        Sign out others
      </Button>
    {/if}
  {/snippet}

  {#if sessionsQuery.isLoading}
    <p class={SETTINGS_EMPTY_CLASS}>Loading…</p>
  {:else if sessionsQuery.isLoadingError}
    <ErrorState message="Couldn’t load browsers." onRetry={() => void sessionsQuery.refetch()} />
  {:else}
    <ul class={SETTINGS_LIST_CLASS}>
      {#each sessions as session (session.id)}
        <AccessRow
          name={session.browser}
          summary={summaryOf(session)}
          details={[{ label: "signed in", value: formatShortDate(session.created_at) }]}
          removeText="sign out"
          onRemove={() => (target = { kind: "one", session })}
        />
      {/each}
    </ul>
  {/if}
</SettingsSection>

<SignOutDialog bind:target confirmedUntil={sessionsQuery.data?.confirmed_until ?? null} />
