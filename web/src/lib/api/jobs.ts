import {
  type JobProgressSnapshot,
  type JobPage,
  type JobResponse,
  type Uuid,
} from "@great-minds/domain";
import { followJob as followJobSnapshots, newUuid } from "@great-minds/client";

import { api, run, stream } from "./app";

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

export function startUrlJob(
  vaultId: Uuid,
  url: string,
  jobId: Uuid = newUuid(),
): Promise<JobResponse> {
  return run(
    api.jobs.startUrlJob({ params: { vault_id: vaultId }, payload: { job_id: jobId, url } }),
  );
}

export function retryUrlJob(
  vaultId: Uuid,
  previousJobId: Uuid,
  jobId: Uuid = newUuid(),
): Promise<JobResponse> {
  return run(
    api.jobs.retryUrlJob({
      params: { vault_id: vaultId, job_id: previousJobId },
      payload: { job_id: jobId },
    }),
  );
}

export function requestCompile(vaultId: Uuid, jobId: Uuid = newUuid()): Promise<JobResponse> {
  return run(
    api.jobs.requestCompile({ params: { vault_id: vaultId }, payload: { job_id: jobId } }),
  );
}

export function cancelJob(vaultId: Uuid, runId: Uuid): Promise<void> {
  return run(api.jobs.cancelCompile({ params: { vault_id: vaultId, run_id: runId } }));
}

export function followJob(
  jobId: Uuid,
  vaultId: Uuid,
  signal?: AbortSignal,
): AsyncIterable<JobProgressSnapshot> {
  return stream(followJobSnapshots(api, vaultId, jobId), signal);
}
