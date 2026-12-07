import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";
import * as Sse from "effect/encoding/Sse";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { BadRequest, Forbidden, NotFound, ServiceUnavailable, Validation } from "./errors.ts";
import { PageParamsQuery, pageOf } from "./pagination.ts";
import { IsoDateTime, Uuid } from "./primitives.ts";
import { VaultIdParams } from "./vaults.ts";

export const URLSource = Schema.Struct({
  job_id: Uuid,
  url: Schema.String,
  origin: Schema.optionalKey(Schema.String),
});
export type URLSource = typeof URLSource.Type;

export const PipelineProgressStep = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  status: Schema.Literals(["pending", "running", "completed", "failed"]),
  done: Schema.NullOr(Schema.Number),
  total: Schema.NullOr(Schema.Number),
  detail: Schema.String,
});
export type PipelineProgressStep = typeof PipelineProgressStep.Type;

export const PipelineStage = Schema.Struct({
  phase: Schema.String,
  steps: Schema.Array(PipelineProgressStep),
});
export type PipelineStage = typeof PipelineStage.Type;

export const PipelineWarning = Schema.Struct({
  phase: Schema.String,
  message: Schema.String,
  count: Schema.Number,
  items: Schema.Array(Schema.String),
});
export type PipelineWarning = typeof PipelineWarning.Type;

export const OutcomeArticle = Schema.Struct({
  title: Schema.String,
  file_path: Schema.String,
});
export type OutcomeArticle = typeof OutcomeArticle.Type;

export const RemovedArticle = Schema.Struct({
  ...OutcomeArticle.fields,
  merged_into: Schema.optionalKey(OutcomeArticle),
});
export type RemovedArticle = typeof RemovedArticle.Type;

export const RunOutcome = Schema.Struct({
  sources: Schema.Number,
  added: Schema.Array(OutcomeArticle),
  changed: Schema.Array(OutcomeArticle),
  removed: Schema.Array(RemovedArticle),
  unchanged: Schema.Number,
});
export type RunOutcome = typeof RunOutcome.Type;

export const RunStage = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["pending", "running", "completed", "failed", "skipped"]),
  steps: Schema.Array(PipelineProgressStep),
  warnings: Schema.Array(PipelineWarning),
});
export type RunStage = typeof RunStage.Type;

export const JobResponse = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  trigger: Schema.Literals(["staged_files", "url", "manual"]),
  source_id: Schema.NullOr(Uuid),
  status: Schema.Literals(["pending", "running", "completed", "failed", "cancelled"]),
  current_phase: Schema.String,
  stages: Schema.Array(PipelineStage),
  warnings: Schema.Array(PipelineWarning),
  error: Schema.NullOr(Schema.String),
  waiting_until: Schema.optionalKey(IsoDateTime),
  created_at: IsoDateTime,
  updated_at: IsoDateTime,
  completed_at: Schema.NullOr(IsoDateTime),
});
export type JobResponse = typeof JobResponse.Type;

export const CompileRequest = Schema.Struct({
  job_id: Uuid,
});
export type CompileRequest = typeof CompileRequest.Type;

export const PipelineRunFilter = Schema.Literals([
  "active",
  "pending",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type PipelineRunFilter = typeof PipelineRunFilter.Type;

export const JobListQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  status: Schema.optionalKey(PipelineRunFilter),
});
export type JobListQuery = typeof JobListQuery.Type;

export const JobPage = pageOf(JobResponse);
export type JobPage = typeof JobPage.Type;

export const JobProgressSnapshot = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  trigger: Schema.Literals(["staged_files", "url", "manual"]),
  job_status: Schema.Literals(["pending", "running", "completed", "failed", "cancelled"]),
  phase: Schema.String,
  stages: Schema.Array(PipelineStage),
  warnings: Schema.Array(PipelineWarning),
  track: Schema.Array(RunStage),
  outcome: Schema.NullOr(RunOutcome),
  error: Schema.optionalKey(Schema.String),
  waiting_until: Schema.optionalKey(IsoDateTime),
  created_at: IsoDateTime,
  updated_at: Schema.NullOr(IsoDateTime),
  completed_at: Schema.NullOr(IsoDateTime),
});
export type JobProgressSnapshot = typeof JobProgressSnapshot.Type;

export const JobSseEvent = Sse.EventEncoded;
export type JobSseEvent = typeof JobSseEvent.Type;

export const JobsApi = HttpApiGroup.make("jobs")
  .add(
    HttpApiEndpoint.post("startUrlJob", "/vaults/:vault_id/jobs/url", {
      params: VaultIdParams,
      payload: URLSource,
      success: JobResponse.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("retryUrlJob", "/vaults/:vault_id/jobs/:job_id/retry", {
      params: { vault_id: Uuid, job_id: Uuid },
      payload: CompileRequest,
      success: JobResponse.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, NotFound, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("listJobs", "/vaults/:vault_id/jobs", {
      params: VaultIdParams,
      query: JobListQuery,
      success: JobPage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("getJob", "/vaults/:vault_id/jobs/:job_id", {
      params: { vault_id: Uuid, job_id: Uuid },
      success: JobResponse,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("streamJob", "/vaults/:vault_id/jobs/:job_id/stream", {
      params: { vault_id: Uuid, job_id: Uuid },
      success: HttpApiSchema.StreamSse({ events: JobSseEvent }),
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("requestCompile", "/vaults/:vault_id/compile", {
      params: VaultIdParams,
      payload: CompileRequest,
      success: JobResponse.pipe(HttpApiSchema.status(202)),
      error: [Forbidden, ServiceUnavailable, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("cancelCompile", "/vaults/:vault_id/compile/:run_id/cancel", {
      params: { vault_id: Uuid, run_id: Uuid },
      success: HttpApiSchema.NoContent,
      error: [Forbidden, Validation],
    }).annotate(Requires, "change"),
  )
  .middleware(AuthMiddleware);
