import type { SessionId, Uuid } from "@great-minds/domain";
import {
  keepPreviousData,
  createInfiniteQuery,
  createMutation,
  useQueryClient,
} from "@tanstack/svelte-query";

import { errorMessage, nextPageOffset } from "@great-minds/client";
import { run } from "#lib/api/app.ts";
import {
  deleteConversation,
  listAccountConversations,
  promoteExchange,
} from "#lib/api/sessions.ts";
import { auth } from "#lib/auth.svelte.ts";
import { invalidateSourceLists } from "#lib/hooks/use-library.svelte.ts";

export function useExchangePromotion() {
  const queryClient = useQueryClient();
  type Promotion = { vaultId: Uuid; sessionId: SessionId; exchangeId: Uuid };
  const mutation = createMutation(() => ({
    mutationFn: ({ vaultId, sessionId, exchangeId }: Promotion) =>
      run(promoteExchange(vaultId, sessionId, exchangeId)),
    onSuccess: async (result, { vaultId }) => {
      if (result.mode === "ingested") await invalidateSourceLists(queryClient, vaultId);
      else await queryClient.invalidateQueries({ queryKey: ["proposals", vaultId] });
    },
  }));

  return {
    get result() {
      return mutation.data;
    },
    get pending() {
      return mutation.isPending;
    },
    get error() {
      return mutation.error
        ? errorMessage(mutation.error, "Couldn't add this answer to the vault.")
        : null;
    },
    promote: (vaultId: Uuid, sessionId: SessionId, exchangeId: Uuid) =>
      mutation.mutate({ vaultId, sessionId, exchangeId }),
  };
}

export function useConversationDeletion() {
  const queryClient = useQueryClient();
  const mutation = createMutation(() => ({
    mutationFn: (sessionId: SessionId) => deleteConversation(sessionId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["conversations"] }),
  }));
  return {
    get pending() {
      return mutation.isPending ? mutation.variables : null;
    },
    get error() {
      return mutation.error
        ? errorMessage(mutation.error, "Couldn't delete this conversation.")
        : null;
    },
    remove: (sessionId: SessionId, onRemoved: () => void) =>
      mutation.mutate(sessionId, { onSuccess: onRemoved }),
  };
}

export function useAccountConversations(search: () => string, pageSize: number = 50) {
  return createInfiniteQuery(() => ({
    queryKey: ["conversations", auth.userId, search()],
    queryFn: ({ pageParam }) =>
      listAccountConversations({
        limit: pageSize,
        offset: pageParam,
        ...(search() === "" ? {} : { search: search() }),
      }),
    placeholderData: keepPreviousData,
    initialPageParam: 0,
    getNextPageParam: (lastPage) => nextPageOffset(lastPage),
    enabled: auth.isAuthenticated,
  }));
}
