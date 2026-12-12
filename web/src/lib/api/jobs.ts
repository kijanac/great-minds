import { followJob as followJobSnapshots, newUuid } from "@great-minds/client";
import type { Uuid } from "@great-minds/domain";

import { api } from "./app";

export const listActiveJobs = (vaultId: Uuid, offset: number) =>
  api.jobs.listJobs({
    params: { vault_id: vaultId },
    query: { limit: 50, offset, status: "active" },
  });

export const startUrlJob = (vaultId: Uuid, url: string, jobId = newUuid()) =>
  api.jobs.startUrlJob({ params: { vault_id: vaultId }, payload: { job_id: jobId, url } });

export const retryUrlJob = (vaultId: Uuid, previousJobId: Uuid, jobId: Uuid) =>
  api.jobs.retryUrlJob({
    params: { vault_id: vaultId, job_id: previousJobId },
    payload: { job_id: jobId },
  });

export const requestCompile = (vaultId: Uuid, jobId = newUuid()) =>
  api.jobs.requestCompile({ params: { vault_id: vaultId }, payload: { job_id: jobId } });

export const cancelJob = (vaultId: Uuid, runId: Uuid) =>
  api.jobs.cancelCompile({ params: { vault_id: vaultId, run_id: runId } });

export const followJob = (vaultId: Uuid, jobId: Uuid) => followJobSnapshots(api, vaultId, jobId);
