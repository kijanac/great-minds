import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { BadRequest, Forbidden, NotFound, ServiceUnavailable, Validation } from "./errors.ts";
import { PageInfo, PageParamsQuery, pageOf } from "./pagination.ts";
import { Email, IsoDateTime, Uuid } from "./primitives.ts";

export const MemberRole = Schema.Literals(["owner", "editor", "viewer"]);
export type MemberRole = typeof MemberRole.Type;

export const AssignableMemberRole = Schema.Literals(["editor", "viewer"]);
export type AssignableMemberRole = typeof AssignableMemberRole.Type;

export const VaultCreate = Schema.Struct({
  name: Schema.String,
  thematic_hint: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type VaultCreate = typeof VaultCreate.Type;

export const VaultRename = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1)),
});
export type VaultRename = typeof VaultRename.Type;

export const Vault = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  owner_id: Uuid,
  created_at: IsoDateTime,
});
export type Vault = typeof Vault.Type;

export const VaultPage = Schema.Struct({
  items: Schema.Array(Vault),
  pagination: PageInfo,
  roles: Schema.Record(Schema.String, MemberRole),
});
export type VaultPage = typeof VaultPage.Type;

export const VaultDetail = Schema.Struct({
  ...Vault.fields,
  role: MemberRole,
  member_count: Schema.Number,
  article_count: Schema.Number,
});
export type VaultDetail = typeof VaultDetail.Type;

export const VaultConfig = Schema.Struct({
  thematic_hint: Schema.String,
  kinds: Schema.Array(Schema.String),
});
export type VaultConfig = typeof VaultConfig.Type;

export const VaultConfigUpdate = Schema.Struct({
  thematic_hint: Schema.optionalKey(Schema.String),
  kinds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type VaultConfigUpdate = typeof VaultConfigUpdate.Type;

export const MemberWithEmail = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  role: MemberRole,
});
export type MemberWithEmail = typeof MemberWithEmail.Type;

export const MemberPage = pageOf(MemberWithEmail);
export type MemberPage = typeof MemberPage.Type;

export const MembershipInvite = Schema.Struct({
  email: Email,
  role: Schema.optionalKey(AssignableMemberRole),
});
export type MembershipInvite = typeof MembershipInvite.Type;

export const MembershipUpdate = Schema.Struct({
  role: AssignableMemberRole,
});
export type MembershipUpdate = typeof MembershipUpdate.Type;

export const OwnershipTransfer = Schema.Struct({
  new_owner_user_id: Uuid,
});
export type OwnershipTransfer = typeof OwnershipTransfer.Type;

export const VaultIdParams = Schema.Struct({ vault_id: Uuid });

export const DraftHintRequest = Schema.Struct({
  description: Schema.String,
});
export type DraftHintRequest = typeof DraftHintRequest.Type;

export const DraftHintResponse = Schema.Struct({
  thematic_hint: Schema.String,
});
export type DraftHintResponse = typeof DraftHintResponse.Type;

export const VaultsApi = HttpApiGroup.make("vaults")
  .add(
    HttpApiEndpoint.get("listVaults", "/vaults", {
      query: PageParamsQuery,
      success: VaultPage,
      error: [Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("createVault", "/vaults", {
      payload: VaultCreate,
      success: Vault.pipe(HttpApiSchema.status("Created")),
      error: [Forbidden, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.post("draftVaultHint", "/vaults/draft-hint", {
      payload: DraftHintRequest,
      success: DraftHintResponse,
      error: [BadRequest, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "ask")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("getVault", "/vaults/:vault_id", {
      params: VaultIdParams,
      success: VaultDetail,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.patch("renameVault", "/vaults/:vault_id", {
      params: VaultIdParams,
      payload: VaultRename,
      success: HttpApiSchema.NoContent,
      error: [Forbidden, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.get("getVaultConfig", "/vaults/:vault_id/config", {
      params: VaultIdParams,
      success: VaultConfig,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.patch("updateVaultConfig", "/vaults/:vault_id/config", {
      params: VaultIdParams,
      payload: VaultConfigUpdate,
      success: VaultConfig,
      error: [Forbidden, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.get("listVaultMembers", "/vaults/:vault_id/members", {
      params: VaultIdParams,
      query: PageParamsQuery,
      success: MemberPage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("inviteVaultMember", "/vaults/:vault_id/members", {
      params: VaultIdParams,
      payload: MembershipInvite,
      success: MemberWithEmail.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.put("updateVaultMember", "/vaults/:vault_id/members/:member_user_id", {
      params: {
        vault_id: Uuid,
        member_user_id: Uuid,
      },
      payload: MembershipUpdate,
      success: MemberWithEmail,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("removeVaultMember", "/vaults/:vault_id/members/:member_user_id", {
      params: {
        vault_id: Uuid,
        member_user_id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("transferVaultOwnership", "/vaults/:vault_id/transfer-ownership", {
      params: VaultIdParams,
      payload: OwnershipTransfer,
      success: HttpApiSchema.NoContent,
      error: [BadRequest, Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("deleteVault", "/vaults/:vault_id", {
      params: VaultIdParams,
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
  )
  .middleware(AuthMiddleware);
