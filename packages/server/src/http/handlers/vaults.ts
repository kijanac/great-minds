import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { QueryService } from "../../conversations/query.ts";
import { VaultDeletion } from "../../deletion.ts";
import { VaultMembers } from "../../vaults/vault-members.ts";
import { VaultsService } from "../../vaults/vaults.ts";
import { WikiService } from "../../library/wiki.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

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
      asUser(VaultsService, (vaultsService, userId) =>
        Effect.gen(function* () {
          const wiki = yield* WikiService;
          const vault = yield* vaultsService.getVaultDetail(userId, params.vault_id);
          return {
            ...vault,
            article_count: yield* wiki.countArticles(userId, params.vault_id),
          };
        }),
      ),
    )
    .handle("renameVault", ({ params, payload }) =>
      asUser(VaultsService, (vaultsService, userId) =>
        vaultsService.renameVault(userId, params.vault_id, payload),
      ),
    )
    .handle("getVaultConfig", ({ params }) =>
      asUser(VaultsService, (vaultsService, userId) =>
        vaultsService.getVaultConfig(userId, params.vault_id),
      ),
    )
    .handle("updateVaultConfig", ({ params, payload }) =>
      asUser(VaultsService, (vaultsService, userId) =>
        vaultsService.updateVaultConfig(userId, params.vault_id, payload),
      ),
    )
    .handle("listVaultMembers", ({ params, query }) =>
      asUser(VaultMembers, (members, userId) => members.list(userId, params.vault_id, query)),
    )
    .handle("inviteVaultMember", ({ params, payload }) =>
      asUser(VaultMembers, (members, userId) => members.invite(userId, params.vault_id, payload)),
    )
    .handle("updateVaultMember", ({ params, payload }) =>
      asUser(VaultMembers, (members, userId) =>
        members.updateRole(userId, params.vault_id, params.member_user_id, payload.role),
      ),
    )
    .handle("removeVaultMember", ({ params }) =>
      asUser(VaultMembers, (members, userId) =>
        members.remove(userId, params.vault_id, params.member_user_id),
      ),
    )
    .handle("transferVaultOwnership", ({ params, payload }) =>
      asUser(VaultMembers, (members, userId) =>
        members.transferOwnership(userId, params.vault_id, payload),
      ),
    )
    .handle("deleteVault", ({ params }) =>
      asUser(VaultDeletion, (deletion, userId) => deletion.deleteVault(userId, params.vault_id)),
    ),
);
