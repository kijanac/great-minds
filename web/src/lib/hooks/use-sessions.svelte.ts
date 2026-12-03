import type { SessionId, Uuid } from "@great-minds/domain";
import {
  keepPreviousData,
  createInfiniteQuery,
  createMutation,
  createQuery,
  useQueryClient,
} from "@tanstack/svelte-query";

import { nextPageOffset } from "@great-minds/client";
import { errorMessage } from "@great-minds/client";
import {
  deleteConversation,
  listAccountConversations,
  listSessions,
  promoteExchange,
} from "#lib/api/sessions.ts";
import { auth } from "#lib/auth.svelte.ts";
import { invalidateSourceLists } from "#lib/hooks/use-library.svelte.ts";
import { activeVault } from "#lib/hooks/use-vault.svelte.ts";

export function useSessions() {
  return createQuery(() => ({
    queryKey: ["vault", activeVault.id, "sessions"],
    queryFn: () => listSessions(),
    enabled: !!activeVault.id,
  }));
}

export function useExchangePromotion() {
  const queryClient = useQueryClient();
  const mutation = createMutation(() => ({
    mutationFn: ({ sessionId, exchangeId }: { sessionId: SessionId; exchangeId: Uuid }) =>
      promoteExchange(sessionId, exchangeId),
    onSuccess: async (result) => {
      if (result.mode === "ingested") await invalidateSourceLists(queryClient, activeVault.id);
      else
        await queryClient.invalidateQueries({
          queryKey: ["proposals", activeVault.id],
        });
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
    promote: (sessionId: SessionId, exchangeId: Uuid) => mutation.mutate({ sessionId, exchangeId }),
  };
}

export function useConversationDeletion() {
  const queryClient = useQueryClient();
  const mutation = createMutation(() => ({
    mutationFn: (sessionId: SessionId) => deleteConversation(sessionId),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["conversations"] }),
        queryClient.invalidateQueries({ queryKey: ["vault"] }),
      ]),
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
    remove: (sessionId: SessionId) => mutation.mutateAsync(sessionId),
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
