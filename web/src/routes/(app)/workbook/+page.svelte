<script lang="ts">
  import { goto } from "$app/navigation";
  import Search from "@lucide/svelte/icons/search";

  import PageHeader from "#lib/components/page-header.svelte";
  import SessionRow from "#lib/components/session-row.svelte";
  import WorkbookTabs from "#lib/components/workbook-tabs.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";
  import { Input } from "#lib/components/ui/input/index.ts";
  import { Separator } from "#lib/components/ui/separator/index.ts";
  import { Skeleton } from "#lib/components/ui/skeleton/index.ts";
  import type { AccountConversation } from "#lib/api/sessions.ts";
  import ConversationDelete from "#lib/components/conversation-delete.svelte";
  import {
    useAccountConversations,
    useConversationDeletion,
  } from "#lib/hooks/use-sessions.svelte.ts";
  import { activeVault, useVaults } from "#lib/hooks/use-vault.svelte.ts";

  const query = useAccountConversations();
  const vaults = useVaults();
  const deletion = useConversationDeletion();
  const place = (session: AccountConversation) => {
    if (!vaults.isSuccess || session.vault_id === activeVault.id) return undefined;
    if (vaults.data.some((vault) => vault.id === session.vault_id))
      return session.vault_name ?? undefined;
    return session.vault_name === null
      ? "deleted vault · read only"
      : `${session.vault_name} · read only`;
  };
  let filter = $state("");

  const sessions = $derived(query.data?.pages.flatMap((page) => page.items) ?? []);
  const filtered = $derived.by(() => {
    const term = filter.trim().toLowerCase();
    return term
      ? sessions.filter((session) =>
          `${session.query} ${session.origin?.passage?.quote ?? ""}`.toLowerCase().includes(term),
        )
      : sessions;
  });
</script>

<svelte:head>
  <title>Workbook | Great Minds</title>
</svelte:head>

<div class="flex h-dvh flex-col overflow-hidden">
  {#snippet filterInput()}
    <div class="flex w-full items-center gap-2">
      <Search size={14} class="shrink-0 text-muted-foreground" />
      <Input
        bind:value={filter}
        class="h-7 rounded-sm border-ink-border bg-transparent px-3 font-serif text-[length:var(--text-small)] text-foreground caret-gold placeholder:text-input focus-visible:border-gold-dim focus-visible:ring-0 dark:bg-transparent"
        placeholder="Find a conversation…"
        aria-label="Find a conversation"
      />
    </div>
  {/snippet}
  <PageHeader />

  <div class="min-h-0 flex-1 overflow-y-auto">
    <main class="mx-auto max-w-[740px] px-4 pt-8 pb-20 md:px-10">
      <WorkbookTabs />
      {#if sessions.length > 0}
        <div class="mb-6">{@render filterInput()}</div>
      {/if}
      {#if query.error}
        <ErrorState
          message="Couldn't load your conversations."
          onRetry={() => void query.refetch()}
        />
      {:else if query.isLoading}
        <div class="space-y-4">
          {#each [0, 1, 2, 3] as row (row)}
            <div class="space-y-2 px-3 py-3">
              <Skeleton class="h-5 w-3/4 bg-ink-raised" />
              <Skeleton class="h-3 w-24 bg-ink-raised" />
            </div>
          {/each}
        </div>
      {:else if filtered.length === 0 && filter}
        <p class="text-[length:var(--text-body)] text-warm-faint">
          No conversations match your filter.
        </p>
      {:else if filtered.length === 0}
        <div class="pt-8 text-center">
          <p class="mb-2 font-serif text-[length:var(--text-body)] text-warm-dim">
            No conversations yet
          </p>
          <p
            class="mb-6 font-mono text-[length:var(--text-chrome)] tracking-[0.06em] text-warm-ghost"
          >
            Ask a question from home, or highlight a passage and ask with btw.
          </p>
          <Button
            variant="ghost"
            onclick={() => void goto("/")}
            class="h-auto px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold-muted hover:bg-transparent hover:text-gold"
          >
            go home →
          </Button>
        </div>
      {:else}
        {#each filtered as session, index (session.id)}
          {#if index > 0}
            <Separator class="my-4 bg-ink-subtle" />
          {/if}
          <SessionRow
            {session}
            place={place(session)}
            onOpen={(id) => void goto(`/sessions/${id}?vault=${session.vault_id}`)}
          >
            {#snippet action()}
              <ConversationDelete
                question={session.query}
                busy={deletion.pending === session.id}
                error={deletion.error}
                onDelete={() => deletion.remove(session.id)}
              />
            {/snippet}
          </SessionRow>
        {/each}

        {#if !filter && query.hasNextPage}
          <div class="mt-6 text-center">
            <Button
              variant="ghost"
              onclick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              class="h-auto px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold-muted hover:bg-transparent hover:text-gold"
            >
              {query.isFetchingNextPage ? "loading…" : "load more"}
            </Button>
          </div>
        {/if}
      {/if}
    </main>
  </div>
</div>
