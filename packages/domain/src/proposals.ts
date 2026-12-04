import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { BadRequest, Conflict, Forbidden, NotFound, Validation } from "./errors.ts";
import { PageParamsQuery, pageOf } from "./pagination.ts";
import { IsoDateTime, Uuid } from "./primitives.ts";
import { VaultIdParams } from "./vaults.ts";

export const ProposalStatus = Schema.Literals(["pending", "approved", "rejected"]);
export type ProposalStatus = typeof ProposalStatus.Type;

export const ProposalApplication = Schema.Literals(["applying", "applied", "not_applied"]);
export type ProposalApplication = typeof ProposalApplication.Type;

export const ProposalOverview = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  status: ProposalStatus,
  application: Schema.NullOr(ProposalApplication),
  source_deleted: Schema.Boolean,
  title: Schema.NullOr(Schema.String),
  content_type: Schema.String,
  created_at: IsoDateTime,
});
export type ProposalOverview = typeof ProposalOverview.Type;

export const Proposal = Schema.Struct({
  ...ProposalOverview.fields,
  user_id: Uuid,
  author: Schema.NullOr(Schema.String),
  dest_path: Schema.String,
  source_id: Uuid,
});
export type Proposal = typeof Proposal.Type;

export const ProposalPage = pageOf(ProposalOverview);
export type ProposalPage = typeof ProposalPage.Type;

export const ProposalListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  status: Schema.optionalKey(ProposalStatus),
});
export type ProposalListQuery = typeof ProposalListQuery.Type;

export const ProposalCreate = Schema.Struct({
  content: Schema.String,
  content_type: Schema.optionalKey(Schema.String),
  title: Schema.optionalKey(Schema.String),
  author: Schema.optionalKey(Schema.String),
});
export type ProposalCreate = typeof ProposalCreate.Type;

export const ProposalUpdate = Schema.Struct({
  status: Schema.Literals(["approved", "rejected"]),
});
export type ProposalUpdate = typeof ProposalUpdate.Type;

export const ProposalsApi = HttpApiGroup.make("proposals")
  .add(
    HttpApiEndpoint.get("listProposals", "/vaults/:vault_id/proposals", {
      params: VaultIdParams,
      query: ProposalListQuery,
      success: ProposalPage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("createProposal", "/vaults/:vault_id/proposals", {
      params: VaultIdParams,
      payload: ProposalCreate,
      success: Proposal.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.get("getProposal", "/vaults/:vault_id/proposals/:proposal_id", {
      params: {
        vault_id: Uuid,
        proposal_id: Uuid,
      },
      success: Proposal,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.patch("reviewProposal", "/vaults/:vault_id/proposals/:proposal_id", {
      params: {
        vault_id: Uuid,
        proposal_id: Uuid,
      },
      payload: ProposalUpdate,
      success: Proposal,
      error: [Forbidden, NotFound, Conflict, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
  )
  .middleware(AuthMiddleware);
