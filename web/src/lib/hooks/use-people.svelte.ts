import type { Uuid } from "@great-minds/domain";
import { createQuery, useQueryClient } from "@tanstack/svelte-query";

import { api, run } from "#lib/api/app.ts";
import { usePendingChanges } from "#lib/hooks/use-pending-changes.svelte.ts";

export type ServerAction = "make-admin" | "remove-admin" | "remove-access";
export type PeopleAction = "approve" | "decline" | ServerAction;

const isAdminAction = (action: PeopleAction) =>
  action === "make-admin" || action === "remove-admin";

export function usePeople() {
  const client = useQueryClient();
  const people = createQuery(() => ({
    queryKey: ["access"],
    queryFn: ({ signal }) => run(api.auth.listAccess(), { signal }),
  }));
  const changes = usePendingChanges<{ readonly id: Uuid; readonly action: PeopleAction }>({
    name: "people-change",
    save: ({ id, action }) =>
      isAdminAction(action)
        ? run(
            api.auth.setAccessAdmin({
              params: { id },
              payload: { admin: action === "make-admin" },
            }),
          )
        : run(
            api.auth.decideAccess({
              params: { id },
              payload: { access: action === "approve" ? "granted" : "denied" },
            }),
          ),
    refresh: ({ action }) => {
      const refreshPeople = client.invalidateQueries({ queryKey: ["access"] });
      if (isAdminAction(action)) return refreshPeople;
      return Promise.all([
        refreshPeople,
        client.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === "vault" && queryKey[2] === "member-candidates",
        }),
      ]);
    },
    failure: ({ action }) =>
      isAdminAction(action) ? "Couldn’t change the admin role." : "Couldn’t change server access.",
  });
  return { people, changes };
}
