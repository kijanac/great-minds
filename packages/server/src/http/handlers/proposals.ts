import { HttpApiBuilder } from "effect/http-api";

import { ProposalsService } from "../../sources/proposals.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const ProposalsHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "proposals",
  (handlers) =>
    handlers
      .handle("listProposals", ({ params, query }) =>
        asUser(ProposalsService, (proposals, userId) =>
          proposals.list(userId, params.vault_id, query),
        ),
      )
      .handle("createProposal", ({ params, payload }) =>
        asUser(ProposalsService, (proposals, userId) =>
          proposals.create(userId, params.vault_id, payload),
        ),
      )
      .handle("getProposal", ({ params }) =>
        asUser(ProposalsService, (proposals, userId) =>
          proposals.get(userId, params.vault_id, params.proposal_id),
        ),
      )
      .handle("reviewProposal", ({ params, payload }) =>
        asUser(ProposalsService, (proposals, userId) =>
          proposals.review(userId, params.vault_id, params.proposal_id, payload),
        ),
      ),
);
