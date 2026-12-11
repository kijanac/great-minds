import type { AssignableMemberRole, Email, Uuid } from "@great-minds/domain";
import { createMutation, createQuery, useQueryClient } from "@tanstack/svelte-query";

import {
  addMember,
  listMemberCandidates,
  listMembers,
  removeMember,
  transferOwnership,
  updateMemberRole,
} from "#lib/api/vaults.ts";

export const vaultMembersQuery = (vaultId: Uuid) => ({
  queryKey: ["vault", vaultId, "members"],
  queryFn: ({ signal }: { signal: AbortSignal }) => listMembers(vaultId, signal),
});

export function useMemberCandidates(
  vaultId: () => Uuid,
  email: () => Email | undefined,
  enabled: () => boolean,
) {
  return createQuery(() => {
    const id = vaultId();
    const address = email();
    return {
      queryKey: ["vault", id, "member-candidates", address],
      queryFn: ({ signal }) => listMemberCandidates(id, address, signal),
      enabled: enabled(),
    };
  });
}

type MembershipChange = { readonly vaultId: Uuid; readonly userId: Uuid } & (
  | { readonly action: "add" | "change"; readonly role: AssignableMemberRole }
  | { readonly action: "remove" }
);

function useRefreshMembers() {
  const client = useQueryClient();
  return (vaultId: Uuid) =>
    Promise.all([
      client.invalidateQueries({ queryKey: ["vault", vaultId, "members"] }),
      client.invalidateQueries({ queryKey: ["vault", vaultId, "member-candidates"] }),
      client.invalidateQueries({ queryKey: ["vault", vaultId, "detail"] }),
    ]);
}

export function useTransferOwnership(vaultId: () => Uuid) {
  const client = useQueryClient();
  const refresh = useRefreshMembers();
  return async (userId: Uuid) => {
    const id = vaultId();
    await transferOwnership(id, userId);
    await refresh(id);
    await client.invalidateQueries({ queryKey: ["vaults"] });
  };
}

export function useChangeMembership() {
  const refresh = useRefreshMembers();
  return createMutation(() => ({
    mutationFn: async ({ vaultId, userId, ...change }: MembershipChange) => {
      switch (change.action) {
        case "add":
          await addMember(vaultId, { user_id: userId, role: change.role });
          break;
        case "change":
          await updateMemberRole(vaultId, userId, change.role);
          break;
        case "remove":
          await removeMember(vaultId, userId);
          break;
      }
    },
    onSettled: (_, __, { vaultId }) => refresh(vaultId),
  }));
}
