<script lang="ts">
  import type { WebSession } from "@great-minds/domain";
  import { createQuery } from "@tanstack/svelte-query";

  import { api, run } from "#lib/api/app.ts";
  import AccessRow from "#lib/components/access-row.svelte";
  import AccessList from "#lib/components/access-list.svelte";
  import SignOutDialog, { type SignOutTarget } from "#lib/components/sign-out-dialog.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { SETTINGS_ACTION_CLASS } from "#lib/control-styles.ts";
  import { formatShortDate } from "#lib/utils.ts";

  const sessionsQuery = createQuery(() => ({
    queryKey: ["web-sessions"],
    queryFn: () => run(api.auth.listWebSessions()),
  }));

  let target = $state<SignOutTarget | null>(null);

  const summaryOf = (session: WebSession) =>
    session.current ? "This browser" : `Last used ${formatShortDate(session.last_used_at)}`;
</script>

<AccessList title="Signed-in browsers" query={sessionsQuery} failure="Couldn’t load browsers.">
  {#snippet action()}
    {#if sessionsQuery.data?.sessions.some((session) => !session.current)}
      <Button
        variant="ghost"
        onclick={() => (target = { kind: "others" })}
        class={SETTINGS_ACTION_CLASS}
      >
        Sign out others
      </Button>
    {/if}
  {/snippet}

  {#snippet rows(data)}
    {#each data.sessions as session (session.id)}
      <AccessRow
        name={session.browser}
        summary={summaryOf(session)}
        details={[{ label: "signed in", value: formatShortDate(session.created_at) }]}
        removeText="sign out"
        onRemove={() => (target = { kind: "one", session })}
      />
    {/each}
  {/snippet}
</AccessList>

<SignOutDialog bind:target confirmedUntil={sessionsQuery.data?.confirmed_until ?? null} />
