import { followJob, newUuid, outcomeHeadline, plural, stoppedHeadline } from "@great-minds/client";
import {
  type JobProgressSnapshot,
  type PageParams,
  PipelineRunFilter,
  type RunOutcome,
  Uuid,
} from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, Option, Record, Stream } from "effect";
import { Command, Flag } from "effect/cli";

import { type Connection } from "../connection.ts";
import { RunStopped, StreamEnded } from "../errors.ts";
import {
  idArgument,
  jobIdFlag,
  lastSnapshot,
  pageFlags,
  printPage,
  type ReadOptions,
  shortDate,
  vaultConnection,
  vaultFlags,
} from "./shared.ts";

const outcomeLines = (outcome: RunOutcome) => {
  const lines = [`${outcomeHeadline(outcome)}.`];
  if (outcome.sources > 0) lines.push(`From ${plural(outcome.sources, "new or edited source")}.`);
  const groups: readonly (readonly [string, readonly string[]])[] = [
    ["New", outcome.added.map((article) => article.title)],
    ["Updated", outcome.changed.map((article) => article.title)],
    [
      "Removed",
      outcome.removed.map((article) =>
        article.merged_into === undefined
          ? article.title
          : `${article.title}  (merged into ${article.merged_into.title})`,
      ),
    ],
  ];
  for (const [label, entries] of groups)
    if (entries.length > 0) lines.push("", `${label}:`, ...entries.map((entry) => `  ${entry}`));
  return lines;
};

export const followRun = (connection: Connection, vaultId: Uuid, jobId: Uuid, json: boolean) =>
  Effect.gen(function* () {
    const stageStatus = new Map<string, string>();
    const run: JobProgressSnapshot = yield* lastSnapshot(
      connection.follow(followJob(connection.api, vaultId, jobId)).pipe(
        Stream.tap((snapshot) =>
          Effect.forEach(
            snapshot.track,
            (stage) => {
              if (stageStatus.get(stage.key) === stage.status || stage.status === "pending")
                return Effect.void;
              stageStatus.set(stage.key, stage.status);
              const mark =
                stage.status === "completed" ? "✓" : stage.status === "failed" ? "✗" : "…";
              return stage.status === "skipped"
                ? Effect.void
                : Console.error(`${mark} ${stage.title}`);
            },
            { discard: true },
          ),
        ),
      ),
      "run",
    );
    if (json) yield* printJson(run);
    if (run.job_status === "cancelled")
      return yield* new RunStopped({ headline: stoppedHeadline("cancelled", null), error: null });
    if (run.job_status === "failed" || run.phase_status === "failed") {
      const stopped = run.track.find((stage) => stage.status === "failed");
      return yield* new RunStopped({
        headline: stoppedHeadline("failed", stopped?.title ?? null),
        error: run.error ?? null,
      });
    }
    if (run.job_status !== "completed") return yield* new StreamEnded({ what: "run" });
    if (!json) {
      for (const line of run.outcome === null ? ["Update finished."] : outcomeLines(run.outcome))
        yield* Console.log(line);
      for (const warning of run.warnings) {
        yield* Console.error(`Left out: ${warning.count} ${warning.message}`);
        for (const item of warning.items) yield* Console.error(`  ${item}`);
      }
    }
  });

export const update = (input: { readonly vault: Option.Option<string>; readonly json: boolean }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const job = yield* connection.use(
      connection.api.jobs.requestCompile({
        params: { vault_id: vaultId },
        payload: { job_id: newUuid() },
      }),
    );
    yield* Console.error(`Update ${job.id} (gm run ${job.id} to follow it again)`);
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const followExistingRun = (
  input: ReadOptions & { readonly run: Uuid; readonly once: boolean },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    if (input.once) {
      const job = yield* connection.use(
        connection.api.jobs.getJob({ params: { vault_id: vaultId, job_id: input.run } }),
      );
      return yield* input.json
        ? printJson(job)
        : Console.log(
            `${job.id}  ${job.status}  ${job.current_phase}${job.error === null ? "" : `: ${job.error}`}`,
          );
    }
    yield* followRun(connection, vaultId, input.run, input.json);
  });

export const cancelRun = (input: ReadOptions & { readonly run: Uuid }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    yield* connection.use(
      connection.api.jobs.cancelCompile({ params: { vault_id: vaultId, run_id: input.run } }),
    );
    yield* input.json ? printJson({}) : Console.log(`Cancellation requested for ${input.run}.`);
  });

export const retryRun = (
  input: ReadOptions & { readonly run: Uuid; readonly jobId: Option.Option<Uuid> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const jobId = Option.getOrElse(input.jobId, newUuid);
    yield* Console.error(
      `Retry request ${jobId} (reuse --job-id ${jobId} if its response is lost)`,
    );
    const job = yield* connection.use(
      connection.api.jobs.retryUrlJob({
        params: { vault_id: vaultId, job_id: input.run },
        payload: { job_id: jobId },
      }),
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const listRuns = (
  input: ReadOptions & PageParams & { readonly status: Option.Option<PipelineRunFilter> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const page = yield* connection.use(
      connection.api.jobs.listJobs({
        params: { vault_id: vaultId },
        query: {
          limit: input.limit,
          offset: input.offset,
          ...Record.getSomes({ status: input.status }),
        },
      }),
    );
    yield* printPage(
      page,
      input.json,
      "No runs yet.",
      (run) => `${run.id}  ${run.status.padEnd(9)}  ${shortDate(run.created_at)}  ${run.trigger}`,
    );
  });

export const runsCommands = [
  Command.make("update", vaultFlags, update).pipe(
    Command.withDescription("Start an Update and follow it to the end"),
  ),
  Command.make(
    "runs",
    {
      ...pageFlags,
      status: Flag.Literals("status", PipelineRunFilter.literals).pipe(
        Flag.withDescription("Only this status, or active"),
        Flag.optional,
      ),
    },
    listRuns,
  ).pipe(Command.withDescription("List recent Updates and uploads")),
  Command.make(
    "run",
    {
      run: idArgument,
      once: Flag.Boolean("once").pipe(
        Flag.withDescription("Read the current status without waiting"),
        Flag.withDefault(false),
      ),
      ...vaultFlags,
    },
    followExistingRun,
  ).pipe(Command.withDescription("Follow a run until it ends and show what it changed")),
  Command.make("cancel", { run: idArgument, ...vaultFlags }, cancelRun).pipe(
    Command.withDescription("Request cancellation of an Update or upload (owner only)"),
  ),
  Command.make("retry", { run: idArgument, jobId: jobIdFlag, ...vaultFlags }, retryRun).pipe(
    Command.withDescription("Retry a failed or cancelled URL import and follow it (owner only)"),
  ),
];
