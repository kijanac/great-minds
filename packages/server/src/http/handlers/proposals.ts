import { HttpApiBuilder } from "effect/http-api";

import { ProposalsService } from "../../sources/proposals.ts";
import { asEditor, asMember, asOwner, MountedGreatMindsApi } from "../handler.ts";

export const ProposalsHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "proposals",
  (handlers) =>
    handlers
      .handle("listProposals", ({ params, query }) =>
        asMember(ProposalsService, params.vault_id, (proposals, grant) =>
          proposals.list(grant, query),
        ),
      )
      .handle("createProposal", ({ params, payload }) =>
        asEditor(ProposalsService, params.vault_id, (proposals, grant) =>
          proposals.create(grant, payload),
        ),
      )
      .handle("getProposal", ({ params }) =>
        asMember(ProposalsService, params.vault_id, (proposals, grant) =>
          proposals.get(grant, params.proposal_id),
        ),
      )
      .handle("reviewProposal", ({ params, payload }) =>
        asOwner(ProposalsService, params.vault_id, (proposals, grant) =>
          proposals.review(grant, params.proposal_id, payload),
        ),
      ),
);
