import type { JobProgressSnapshot, Uuid } from "@great-minds/domain";
import { useQueryClient } from "@tanstack/svelte-query";

import { errorMessage } from "@great-minds/client";
import { stream } from "#lib/api/app.ts";
import { followJob } from "#lib/api/jobs.ts";

export function useJobSSE(jobId: () => Uuid | null, jobVaultId: () => Uuid | null) {
  const queryClient = useQueryClient();
  let snapshot = $state<JobProgressSnapshot | null>(null);
  let streamError = $state<string | null>(null);
  let connection = $state(0);
  let followed: string | null = null;
  const terminal = $derived.by(() => {
    const status = snapshot?.job_status;
    return status === "cancelled" || status === "failed" || status === "completed" ? status : null;
  });

  $effect(() => {
    const id = jobId();
    const vaultId = jobVaultId();
    void connection;
    if (!id || !vaultId) return;
    const target = `${vaultId}/${id}`;
    if (followed !== target) {
      followed = target;
      snapshot = null;
    }
    streamError = null;
    const controller = new AbortController();

    const follow = async () => {
      try {
        for await (const next of stream(followJob(vaultId, id), controller.signal)) {
          if (controller.signal.aborted) return;
          snapshot = next;
        }
        if (!controller.signal.aborted && terminal === null)
          streamError = "Progress stream ended before the run finished";
      } catch (error) {
        if (controller.signal.aborted) return;
        streamError = errorMessage(error, "Progress stream unavailable");
      }
      if (controller.signal.aborted) return;
      void queryClient.invalidateQueries({
        queryKey: ["vault", vaultId, "active-job"],
      });
    };

    void follow();
    return () => controller.abort();
  });

  $effect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && terminal === null) connection += 1;
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  });

  return {
    get snapshot() {
      return snapshot;
    },
    get running() {
      return snapshot !== null && terminal === null;
    },
    get overallDone() {
      return terminal === "completed";
    },
    get overallError() {
      return terminal === "failed" ? (snapshot?.error ?? "Pipeline failed") : null;
    },
    get overallCancelled() {
      return terminal === "cancelled";
    },
    get streamError() {
      return streamError;
    },
    reconnect() {
      connection += 1;
    },
  };
}
