import { errorMessage } from "@great-minds/client";
import { createMutation, useMutationState, type MutationState } from "@tanstack/svelte-query";

export function usePendingChanges<Change>(options: {
  readonly name: string;
  readonly save: (change: Change) => Promise<unknown>;
  readonly refresh: (change: Change) => Promise<unknown>;
  readonly failure: (change: Change) => string;
}) {
  const mutationKey = [options.name];
  let error = $state<string | null>(null);
  const mutation = createMutation(() => ({
    mutationKey,
    scope: { id: options.name },
    mutationFn: options.save,
    onError: (cause: Error, change: Change) => {
      error = errorMessage(cause, options.failure(change));
    },
    onSettled: (_data: unknown, _error: Error | null, change: Change) => options.refresh(change),
  }));
  const states = useMutationState<MutationState<unknown, Error, Change>>({
    filters: { mutationKey, exact: true, status: "pending" },
  });
  return {
    get pending(): readonly Change[] {
      return states.flatMap(({ variables }) => (variables === undefined ? [] : [variables]));
    },
    get error() {
      return error;
    },
    apply: (change: Change) => {
      error = null;
      mutation.mutate(change);
    },
  };
}
