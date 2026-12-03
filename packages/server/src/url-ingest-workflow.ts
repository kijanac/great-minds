import { VaultFiles, pipelineRuns, urlIngestRequests } from "@great-minds/database";
import { BadRequest, Conflict, Uuid } from "@great-minds/domain";
import { eq } from "drizzle-orm";
import { Cause, Effect, Schema } from "effect";
import * as Activity from "effect/workflow/Activity";
import * as Workflow from "effect/workflow/Workflow";

import { causeDetails, formatError } from "./error-details.ts";
import { IngestService } from "./ingest.ts";
import { StructuredLogger } from "./logging.ts";
import {
  endedByRunNotActive,
  PipelineRunsService,
  progressSteps,
  RunNotActive,
} from "./pipeline-runs.ts";
import { parseCanonicalSourceUrl } from "./source-identity.ts";
import { SourceDocumentsService } from "./source-documents.ts";

export const URL_INGEST_STEP_LABELS = {
  fetch_url: "Fetching source URL",
  convert_document: "Converting source document",
  index_document: "Indexing source document",
} as const;

export class UrlIngestWorkflowError extends Schema.TaggedError<UrlIngestWorkflowError>()(
  "UrlIngestWorkflowError",
  { message: Schema.String },
) {}

export const UrlIngestWorkflow = Workflow.make("UrlIngest", {
  payload: { vaultId: Uuid, pipelineRunId: Uuid },
  idempotencyKey: ({ pipelineRunId }) => pipelineRunId,
  success: Schema.Void,
  error: Schema.Union([UrlIngestWorkflowError, RunNotActive]),
});

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const reason = cause.reasons.find(Cause.isFailReason);
  const error = reason?.error;
  return error instanceof BadRequest || error instanceof Conflict
    ? error.detail
    : formatError(causeDetails(cause));
};

export const UrlIngestWorkflowLive = UrlIngestWorkflow.toLayer((payload) =>
  Activity.make({
    name: "url-ingest-persist",
    success: Schema.Void,
    error: Schema.Union([UrlIngestWorkflowError, RunNotActive]),
    execute: Effect.gen(function* () {
      const vaultFiles = yield* VaultFiles;
      const ingest = yield* IngestService;
      const sources = yield* SourceDocumentsService;
      const pipeline = yield* PipelineRunsService;
      const runId = payload.pipelineRunId;
      const vaultId = payload.vaultId;
      const rows = yield* vaultFiles.vault(vaultId).query((d) =>
        d
          .select({
            vaultId: pipelineRuns.vaultId,
            canonicalUrl: urlIngestRequests.canonicalUrl,
            origin: urlIngestRequests.origin,
            sourceIncarnationId: urlIngestRequests.sourceIncarnationId,
          })
          .from(urlIngestRequests)
          .innerJoin(pipelineRuns, eq(pipelineRuns.id, urlIngestRequests.id))
          .where(eq(urlIngestRequests.id, runId))
          .limit(1),
      );
      const request = rows[0];
      if (request === undefined) {
        return yield* Effect.die(new Error(`URL ingest request ${runId} not found`));
      }
      yield* pipeline.requireActive(vaultId, runId);
      if (request.sourceIncarnationId === null) {
        return yield* new UrlIngestWorkflowError({
          message: "This URL import predates source ownership tracking. Retry it as a new import.",
        });
      }
      const source = yield* sources.admission(request.vaultId, request.sourceIncarnationId);

      yield* pipeline.updateProgress(
        vaultId,
        runId,
        "source_ingest",
        "started",
        progressSteps(URL_INGEST_STEP_LABELS, "fetch_url", {
          counts: { fetch_url: [0, 1] },
        }),
      );
      const canonicalUrl = yield* parseCanonicalSourceUrl(request.canonicalUrl).pipe(Effect.orDie);
      yield* ingest.ingestUrl(source, canonicalUrl, request.origin ?? undefined, runId);
      yield* pipeline.updateProgress(
        vaultId,
        runId,
        "source_ingest",
        "completed",
        progressSteps(URL_INGEST_STEP_LABELS, "index_document", {
          completed: new Set(Object.keys(URL_INGEST_STEP_LABELS)),
          counts: { fetch_url: [1, 1] },
        }),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt;
          if (endedByRunNotActive(cause))
            return yield* new RunNotActive({ runId: payload.pipelineRunId });
          const message = failureMessage(cause);
          const pipeline = yield* PipelineRunsService;
          const logger = yield* StructuredLogger;
          yield* pipeline.updateProgress(
            payload.vaultId,
            payload.pipelineRunId,
            "source_ingest",
            "failed",
            progressSteps(URL_INGEST_STEP_LABELS, "fetch_url", {
              failed: new Set(["fetch_url"]),
              details: { fetch_url: message },
            }),
            message,
          );
          yield* logger.error("url_ingest_workflow_failed", {
            pipeline_run_id: payload.pipelineRunId,
            error_message: message,
          });
          return yield* new UrlIngestWorkflowError({ message });
        }),
      ),
    ),
  }),
);
