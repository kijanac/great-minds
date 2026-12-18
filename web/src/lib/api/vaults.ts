import {
  type AssignableMemberRole,
  type Email,
  type MemberAccount,
  type MembershipAdd,
  type MemberWithEmail,
  type PageParams,
  type Vault,
  type VaultConfig,
  type VaultConfigUpdate,
  type VaultCreate,
  type VaultDetail,
  type Uuid,
} from "@great-minds/domain";
import { Effect } from "effect";

import { api, run } from "./app";
import { allVaults } from "@great-minds/client";

export type { VaultConfig, VaultConfigUpdate, VaultDetail };
export type Membership = MemberWithEmail;
export type VaultOverview = Vault;
export type CreateVaultInput = VaultCreate;

async function allMembers<T>(
  loadPage: (query: PageParams) => Promise<{ items: readonly T[]; pagination: { total: number } }>,
): Promise<readonly T[]> {
  const items: T[] = [];
  for (;;) {
    const page = await loadPage({ limit: 200, offset: items.length });
    items.push(...page.items);
    if (page.items.length === 0 || items.length >= page.pagination.total) return items;
  }
}

export function fetchVaults(signal?: AbortSignal) {
  return run(
    allVaults(api).pipe(
      Effect.map(({ items, roles }) => items.map((vault) => ({ ...vault, role: roles[vault.id] }))),
    ),
    { signal },
  );
}

export function createVault(input: CreateVaultInput): Promise<VaultOverview> {
  return run(api.vaults.createVault({ payload: input }));
}

export function renameVault(vaultId: Uuid, name: string): Promise<void> {
  return run(api.vaults.renameVault({ params: { vault_id: vaultId }, payload: { name } }));
}

export function getVaultDetail(vaultId: Uuid): Promise<VaultDetail> {
  return run(api.vaults.getVault({ params: { vault_id: vaultId } }));
}

export function listMembers(vaultId: Uuid, signal?: AbortSignal): Promise<readonly Membership[]> {
  return allMembers((query) =>
    run(api.vaults.listVaultMembers({ params: { vault_id: vaultId }, query }), { signal }),
  );
}

export function listMemberCandidates(
  vaultId: Uuid,
  email?: Email,
  signal?: AbortSignal,
): Promise<readonly MemberAccount[]> {
  return allMembers((query) =>
    run(
      api.vaults.listMemberCandidates({
        params: { vault_id: vaultId },
        query: email === undefined ? query : { ...query, email },
      }),
      { signal },
    ),
  );
}

export function addMember(vaultId: Uuid, payload: MembershipAdd): Promise<Membership> {
  return run(api.vaults.addVaultMember({ params: { vault_id: vaultId }, payload }));
}

export function updateMemberRole(
  vaultId: Uuid,
  userId: Uuid,
  role: AssignableMemberRole,
): Promise<Membership> {
  return run(
    api.vaults.updateVaultMember({
      params: { vault_id: vaultId, member_user_id: userId },
      payload: { role },
    }),
  );
}

export function removeMember(vaultId: Uuid, userId: Uuid): Promise<void> {
  return run(
    api.vaults.removeVaultMember({
      params: { vault_id: vaultId, member_user_id: userId },
    }),
  );
}

export function transferOwnership(vaultId: Uuid, newOwnerUserId: Uuid): Promise<void> {
  return run(
    api.vaults.transferVaultOwnership({
      params: { vault_id: vaultId },
      payload: { new_owner_user_id: newOwnerUserId },
    }),
  );
}

export function deleteVault(vaultId: Uuid): Promise<void> {
  return run(api.vaults.deleteVault({ params: { vault_id: vaultId } }));
}

export function getVaultConfig(vaultId: Uuid): Promise<VaultConfig> {
  return run(api.vaults.getVaultConfig({ params: { vault_id: vaultId } }));
}

export function updateVaultConfig(vaultId: Uuid, patch: VaultConfigUpdate): Promise<VaultConfig> {
  return run(api.vaults.updateVaultConfig({ params: { vault_id: vaultId }, payload: patch }));
}

export function draftThematicHint(description: string): Promise<string> {
  return run(
    api.vaults
      .draftVaultHint({ payload: { description } })
      .pipe(Effect.map((response) => response.thematic_hint)),
  );
}
