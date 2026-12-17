<script lang="ts">
  import { beforeNavigate, preloadCode } from "$app/navigation";
  import { sessionLabel } from "@great-minds/domain";
  import { untrack } from "svelte";
  import { useSavedSession } from "#lib/hooks/use-saved-session.svelte.ts";
  import type { AccountConversation } from "#lib/api/sessions.ts";
  import ConversationDelete from "#lib/components/conversation-delete.svelte";
  import ConversationRows from "#lib/components/conversation-rows.svelte";
  import { Button } from "#lib/components/ui/button/index.ts";
  import { ErrorState, LoadingState } from "#lib/components/ui/feedback/index.ts";

  let {
    items,
    active,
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
    active: boolean;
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
  let selection = $state.raw<{ item: AccountConversation; full: boolean } | null>(null);
  const opening = $derived(selection?.item);
  const saved = useSavedSession(
    () => opening?.id ?? null,
    () => opening?.vault_id ?? null,
  );
  const prepare = () => void preloadCode("/(app)/sessions/[id]").catch(() => {});

  function select(item: AccountConversation) {
    if (opening?.id === item.id && saved.error) {
      void saved.refetch();
      return;
    }
    selection = opening?.id === item.id ? null : { item, full };
    if (selection) prepare();
  }

  beforeNavigate(({ to }) => {
    if (to?.route.id !== "/(app)/sessions/[id]" || to.params?.id !== opening?.id) selection = null;
  });

  $effect(() => {
    const item = opening;
    if (!item) return;
    if (
      !active ||
      selection?.full !== full ||
      deleting === item.id ||
      !items.some((candidate) => candidate.id === item.id)
    )
      selection = null;
    else if (saved.data?.session.id === item.id) untrack(() => onOpen(item));
  });
</script>

<ConversationRows
  {items}
  {full}
  {place}
  onOpen={select}
  onPrepare={prepare}
  opening={saved.error ? null : opening?.id}
>
  {#snippet action(conversation)}
    <ConversationDelete
      question={sessionLabel(conversation)}
      busy={deleting === conversation.id}
      error={deleteError}
      onDelete={(done) => onDelete(conversation, done)}
    />
  {/snippet}
  {#snippet failure(item)}
    {#if opening?.id === item.id && saved.error}
      <ErrorState message="Couldn’t open this conversation." onRetry={() => void saved.refetch()} />
    {/if}
  {/snippet}
</ConversationRows>

{#if full}
  {#if error && items.length === 0}
    <ErrorState message="Couldn't load your conversations." {onRetry} />
  {:else if loading && items.length === 0}
    <LoadingState inline label="Loading conversations…" />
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
