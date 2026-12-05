<script lang="ts">
  import type { AccountConversation } from "#lib/api/sessions.ts";
  import ConversationDelete from "#lib/components/conversation-delete.svelte";
  import ConversationRows from "#lib/components/conversation-rows.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState } from "#lib/components/ui/feedback/index.ts";

  let {
    items,
    full,
    filtered,
    loading,
    error,
    hasNextPage,
    fetchingNextPage,
    deleting,
    deleteError,
    place,
    onOpen,
    onDelete,
    onLoadMore,
    onRetry,
  }: {
    items: readonly AccountConversation[];
    full: boolean;
    filtered: boolean;
    loading: boolean;
    error: boolean;
    hasNextPage: boolean;
    fetchingNextPage: boolean;
    deleting: string | null;
    deleteError: string | null;
    place: (conversation: AccountConversation) => { label: string; lost: boolean };
    onOpen: (conversation: AccountConversation) => void;
    onDelete: (conversation: AccountConversation, done: () => void) => void;
    onLoadMore: () => void;
    onRetry: () => void;
  } = $props();
</script>

<ConversationRows {items} {full} {place} {onOpen}>
  {#snippet action(conversation)}
    <ConversationDelete
      question={conversation.query}
      busy={deleting === conversation.id}
      error={deleteError}
      onDelete={(done) => onDelete(conversation, done)}
    />
  {/snippet}
</ConversationRows>

{#if full}
  {#if error}
    <ErrorState message="Couldn't load your conversations." {onRetry} />
  {:else if loading && items.length === 0}
    <p class="pt-6 text-center font-mono text-[length:var(--text-chrome)] text-warm-ghost">
      loading…
    </p>
  {:else if items.length === 0}
    <p class="pt-6 text-center font-serif text-[length:var(--text-body)] text-warm-faint">
      {filtered ? "No conversations match." : "No conversations yet. Ask a question above."}
    </p>
  {:else if hasNextPage}
    <div class="mt-6 text-center">
      <Button
        variant="ghost"
        onclick={onLoadMore}
        disabled={fetchingNextPage}
        class="h-auto px-3 py-1.5 font-mono text-[length:var(--text-chrome)] tracking-[0.1em] text-gold-muted hover:bg-transparent hover:text-gold"
      >
        {fetchingNextPage ? "loading…" : "load more"}
      </Button>
    </div>
  {/if}
{/if}
