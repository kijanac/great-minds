import { Schema } from "effect";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AttentionApi } from "./attention.ts";
import { AuthApi } from "./auth.ts";
import { CostsApi } from "./costs.ts";
import { DocumentsApi } from "./documents.ts";
import { RequestValidation } from "./errors.ts";
import { IngestApi } from "./ingest.ts";
import { JobsApi } from "./jobs.ts";
import { ProposalsApi } from "./proposals.ts";
import { RefsApi } from "./references.ts";
import { RepliesApi } from "./replies.ts";
import { SessionsApi } from "./sessions.ts";
import { SharesApi } from "./shares.ts";
import { SourcesApi } from "./sources.ts";
import { VaultsApi } from "./vaults.ts";
import { WikiApi } from "./wiki.ts";

export * from "./access.ts";
export * from "./attention.ts";
export * from "./auth.ts";
export * from "./citations.ts";
export * from "./costs.ts";
export * from "./documents.ts";
export * from "./error-details.ts";
export * from "./errors.ts";
export * from "./ingest.ts";
export * from "./jobs.ts";
export * from "./markdown.ts";
export * from "./pagination.ts";
export * from "./passages.ts";
export * from "./primitives.ts";
export * from "./proposals.ts";
export * from "./references.ts";
export * from "./replies.ts";
export * from "./research.ts";
export * from "./sessions.ts";
export * from "./shares.ts";
export * from "./sources.ts";
export * from "./user-agent.ts";
export * from "./vaults.ts";
export * from "./wiki.ts";

const MetaApi = HttpApiGroup.make("meta").add(
  HttpApiEndpoint.get("health", "/health", {
    success: Schema.Struct({
      status: Schema.Literal("ok"),
      release: Schema.optionalKey(Schema.String),
    }),
  }),
);

export const GreatMindsApi = HttpApi.make("great-minds")
  .add(
    MetaApi,
    AuthApi,
    VaultsApi,
    SourcesApi,
    IngestApi,
    ProposalsApi,
    JobsApi,
    AttentionApi,
    WikiApi,
    DocumentsApi,
    SessionsApi,
    RepliesApi,
    RefsApi,
    SharesApi,
    CostsApi,
  )
  .middleware(RequestValidation);
