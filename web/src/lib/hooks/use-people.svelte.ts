import type { AccessDecision, Uuid } from "@great-minds/domain";
import { createQuery, useQueryClient } from "@tanstack/svelte-query";

import { api, run } from "#lib/api/app.ts";
import { usePendingChanges } from "#lib/hooks/use-pending-changes.svelte.ts";

export function usePeople() {
  const client = useQueryClient();
  const people = createQuery(() => ({
    queryKey: ["access"],
    queryFn: ({ signal }) => run(api.auth.listAccess(), { signal }),
  }));
  const decisions = usePendingChanges<AccessDecision & { readonly id: Uuid }>({
    name: "access-decision",
    save: ({ id, access }) => run(api.auth.decideAccess({ params: { id }, payload: { access } })),
    refresh: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["access"] }),
        client.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === "vault" && queryKey[2] === "member-candidates",
        }),
      ]),
    failure: () => "Couldn’t change server access.",
  });
  return { people, decisions };
}
