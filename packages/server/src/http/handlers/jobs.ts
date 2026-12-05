import { CurrentAuth } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { JobsService } from "../../update/jobs.ts";
import { parseCanonicalSourceUrl } from "../../sources/source-identity.ts";
import { UrlIngestService } from "../../sources/url-ingest.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const JobsHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "jobs", (handlers) =>
  handlers
    .handle("startUrlJob", ({ params, payload }) =>
      Effect.gen(function* () {
        const urlIngest = yield* UrlIngestService;
        const current = yield* CurrentAuth;
        const canonicalUrl = yield* parseCanonicalSourceUrl(payload.url);
        return yield* urlIngest.start(current.user_id, params.vault_id, {
          jobId: payload.job_id,
          url: canonicalUrl,
          ...(payload.origin === undefined ? {} : { origin: payload.origin }),
        });
      }),
    )
    .handle("retryUrlJob", ({ params, payload }) =>
      asUser(UrlIngestService, (urlIngest, userId) =>
        urlIngest.retry(userId, params.vault_id, params.job_id, payload.job_id),
      ),
    )
    .handle("listJobs", ({ params, query }) =>
      asUser(JobsService, (jobs, userId) => jobs.list(userId, params.vault_id, query)),
    )
    .handle("getJob", ({ params }) =>
      asUser(JobsService, (jobs, userId) => jobs.get(userId, params.vault_id, params.job_id)),
    )
    .handle("streamJob", ({ params }) =>
      asUser(JobsService, (jobs, userId) => jobs.stream(userId, params.vault_id, params.job_id)),
    )
    .handle("requestCompile", ({ params, payload }) =>
      asUser(JobsService, (jobs, userId) =>
        jobs.requestCompile(userId, params.vault_id, payload.job_id),
      ),
    )
    .handle("cancelCompile", ({ params }) =>
      asUser(JobsService, (jobs, userId) =>
        jobs.cancelCompile(userId, params.vault_id, params.run_id),
      ),
    ),
);
