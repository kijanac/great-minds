import type { Uuid } from "@great-minds/domain";
import { createMutation, useQueryClient } from "@tanstack/svelte-query";

import { errorMessage } from "@great-minds/client";
import { run } from "#lib/api/app.ts";
import { promoteReference } from "#lib/api/references.ts";
import { invalidateSourceLists } from "#lib/hooks/use-library.svelte.ts";

export function useReferencePromotion() {
  const queryClient = useQueryClient();
  const mutation = createMutation(() => ({
    mutationFn: ({ vaultId, path }: { vaultId: Uuid; path: string }) =>
      run(promoteReference(vaultId, path)),
    onSuccess: (_, { vaultId }) => invalidateSourceLists(queryClient, vaultId),
  }));

  return {
    get error() {
      return mutation.error ? errorMessage(mutation.error) : null;
    },
    get pending() {
      return mutation.isPending;
    },
    promote: (vaultId: Uuid, path: string, onPromoted: (source: { readonly id: Uuid }) => void) =>
      mutation.mutate({ vaultId, path }, { onSuccess: onPromoted }),
  };
}
