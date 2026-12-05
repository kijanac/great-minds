import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { JobsService } from "../../update/jobs.ts";
import { parseCanonicalSourceUrl } from "../../sources/source-identity.ts";
import { UrlIngestService } from "../../sources/url-ingest.ts";
import { asMember, asOwner, MountedGreatMindsApi } from "../handler.ts";

export const JobsHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "jobs", (handlers) =>
  handlers
    .handle("startUrlJob", ({ params, payload }) =>
      Effect.gen(function* () {
        const url = yield* parseCanonicalSourceUrl(payload.url);
        return yield* asOwner(UrlIngestService, params.vault_id, (urlIngest, grant) =>
          urlIngest.start(grant, {
            jobId: payload.job_id,
            url,
            ...(payload.origin === undefined ? {} : { origin: payload.origin }),
          }),
        );
      }),
    )
    .handle("retryUrlJob", ({ params, payload }) =>
      asOwner(UrlIngestService, params.vault_id, (urlIngest, grant) =>
        urlIngest.retry(grant, params.job_id, payload.job_id),
      ),
    )
    .handle("listJobs", ({ params, query }) =>
      asMember(JobsService, params.vault_id, (jobs, grant) => jobs.list(grant, query)),
    )
    .handle("getJob", ({ params }) =>
      asMember(JobsService, params.vault_id, (jobs, grant) => jobs.get(grant, params.job_id)),
    )
    .handle("streamJob", ({ params }) =>
      asMember(JobsService, params.vault_id, (jobs, grant) => jobs.stream(grant, params.job_id)),
    )
    .handle("requestCompile", ({ params, payload }) =>
      asOwner(JobsService, params.vault_id, (jobs, grant) =>
        jobs.requestCompile(grant, payload.job_id),
      ),
    )
    .handle("cancelCompile", ({ params }) =>
      asOwner(JobsService, params.vault_id, (jobs, grant) =>
        jobs.cancelCompile(grant, params.run_id),
      ),
    ),
);
