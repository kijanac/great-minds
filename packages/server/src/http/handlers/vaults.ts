import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { QueryService } from "../../conversations/query.ts";
import { VaultDeletion } from "../../deletion.ts";
import { VaultMembers } from "../../vaults/vault-members.ts";
import { VaultsService } from "../../vaults/vaults.ts";
import { WikiService } from "../../library/wiki.ts";
import { asMember, asOwner, asUser, MountedGreatMindsApi } from "../handler.ts";
import { grantMember } from "../../vaults/vault-access.ts";

export const VaultHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "vaults", (handlers) =>
  handlers
    .handle("listVaults", ({ query }) =>
      asUser(VaultsService, (vaultsService, userId) => vaultsService.listVaults(userId, query)),
    )
    .handle("createVault", ({ payload }) =>
      asUser(VaultsService, (vaultsService, userId) => vaultsService.createVault(userId, payload)),
    )
    .handle("draftVaultHint", ({ payload }) =>
      asUser(QueryService, (query, userId) => query.draftHint(userId, payload.description)),
    )
    .handle("getVault", ({ params }) =>
      Effect.gen(function* () {
        const grant = yield* grantMember(params.vault_id, "Not a member of this vault");
        const vault = yield* (yield* VaultsService).getVaultDetail(grant);
        return { ...vault, article_count: yield* (yield* WikiService).countArticles(grant) };
      }),
    )
    .handle("renameVault", ({ params, payload }) =>
      asOwner(VaultsService, params.vault_id, (vaultsService, grant) =>
        vaultsService.renameVault(grant, payload),
      ),
    )
    .handle("getVaultConfig", ({ params }) =>
      asMember(VaultsService, params.vault_id, (vaultsService, grant) =>
        vaultsService.getVaultConfig(grant),
      ),
    )
    .handle("updateVaultConfig", ({ params, payload }) =>
      asOwner(VaultsService, params.vault_id, (vaultsService, grant) =>
        vaultsService.updateVaultConfig(grant, payload),
      ),
    )
    .handle("listVaultMembers", ({ params, query }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) => members.list(grant, query)),
    )
    .handle("listMemberCandidates", ({ params, query }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) => members.candidates(grant, query)),
    )
    .handle("addVaultMember", ({ params, payload }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) => members.add(grant, payload)),
    )
    .handle("updateVaultMember", ({ params, payload }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) =>
        members.updateRole(grant, params.member_user_id, payload.role),
      ),
    )
    .handle("removeVaultMember", ({ params }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) =>
        members.remove(grant, params.member_user_id),
      ),
    )
    .handle("transferVaultOwnership", ({ params, payload }) =>
      asOwner(VaultMembers, params.vault_id, (members, grant) =>
        members.transferOwnership(grant, payload),
      ),
    )
    .handle("deleteVault", ({ params }) =>
      asUser(VaultDeletion, (deletion, userId) => deletion.deleteVault(userId, params.vault_id)),
    ),
);
