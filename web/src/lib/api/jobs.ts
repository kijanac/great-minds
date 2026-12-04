import {
  type JobProgressSnapshot,
  type JobPage,
  type JobResponse,
  type Uuid,
} from "@great-minds/domain";
import { followJob as followJobSnapshots, newUuid } from "@great-minds/client";

import { api, run, stream } from "./app";
import { inVault } from "./selected-vault";

export type { JobProgressSnapshot, JobResponse };

export function listActiveJobs(
  vaultId: Uuid,
  offset: number,
  signal?: AbortSignal,
): Promise<JobPage> {
  return run(
    api.jobs.listJobs({
      params: { vault_id: vaultId },
      query: { limit: 50, offset, status: "active" },
    }),
    { signal },
  );
}

export function startUrlJob(url: string, jobId: Uuid = newUuid()): Promise<JobResponse> {
  return run(
    inVault((vault_id) =>
      api.jobs.startUrlJob({ params: { vault_id }, payload: { job_id: jobId, url } }),
    ),
  );
}

export function retryUrlJob(
  previousJobId: Uuid,
  jobId: Uuid = newUuid(),
  vaultId?: Uuid,
): Promise<JobResponse> {
  return run(
    inVault(
      (vault_id) =>
        api.jobs.retryUrlJob({
          params: { vault_id, job_id: previousJobId },
          payload: { job_id: jobId },
        }),
      vaultId,
    ),
  );
}

export function requestCompile(jobId: Uuid = newUuid(), vaultId?: Uuid): Promise<JobResponse> {
  return run(
    inVault(
      (vault_id) => api.jobs.requestCompile({ params: { vault_id }, payload: { job_id: jobId } }),
      vaultId,
    ),
  );
}

export function cancelJob(runId: Uuid, vaultId?: Uuid): Promise<void> {
  return run(
    inVault((vault_id) => api.jobs.cancelCompile({ params: { vault_id, run_id: runId } }), vaultId),
  );
}

export function followJob(
  jobId: Uuid,
  vaultId: Uuid,
  signal?: AbortSignal,
): AsyncIterable<JobProgressSnapshot> {
  return stream(followJobSnapshots(api, vaultId, jobId), signal);
}
