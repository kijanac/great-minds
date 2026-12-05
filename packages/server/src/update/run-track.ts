import type { pipelineRuns } from "@great-minds/database";
import type { PipelineProgressStep, PipelineWarning, RunStage } from "@great-minds/domain";

import { Struct } from "effect";

import { COMPILE_PHASE_ORDER, COMPILE_PHASES, COMPILE_STAGES } from "./compile-contract.ts";
import { STAGED_FILE_INGEST_STEP_LABELS } from "../sources/staged-file-ingest-workflow.ts";
import { URL_INGEST_STEP_LABELS } from "../sources/url-ingest-workflow.ts";

type StageDefinition = {
  readonly key: string;
  readonly label: string;
  readonly title: string;
  readonly steps: readonly (readonly [phase: string, key: string, label: string])[];
};

const fromLabels = (labels: Record<string, string>) =>
  Object.entries(labels).map(([key, label]) => ["source_ingest", key, label] as const);

const UPLOAD: StageDefinition = {
  key: "upload",
  label: "Uploading",
  title: "Adding your files",
  steps: fromLabels(STAGED_FILE_INGEST_STEP_LABELS),
};

const FETCH: StageDefinition = {
  key: "fetch",
  label: "Fetching",
  title: "Adding the page",
  steps: fromLabels(URL_INGEST_STEP_LABELS),
};

const COMPILE: readonly StageDefinition[] = Struct.keys(COMPILE_STAGES).map((key) => ({
  key,
  ...COMPILE_STAGES[key],
  steps: COMPILE_PHASE_ORDER.flatMap((phase) =>
    Object.entries(COMPILE_PHASES[phase].steps)
      .filter(([, step]) => step.stage === key)
      .map(([step, { label }]) => [phase, step, label] as const),
  ),
}));

const definitionsFor = (trigger: (typeof pipelineRuns.$inferSelect)["trigger"]) =>
  trigger === "staged_files"
    ? [UPLOAD, ...COMPILE]
    : trigger === "url"
      ? [FETCH, ...COMPILE]
      : COMPILE;

export const runTrack = (row: typeof pipelineRuns.$inferSelect): readonly RunStage[] => {
  const stored = new Map(row.stages.map((stage) => [stage.phase, stage.steps]));
  const definitions = definitionsFor(row.trigger);
  const owner = (warning: PipelineWarning) =>
    definitions.find((definition) => definition.steps.some(([, key]) => key === warning.phase)) ??
    definitions.find((definition) => definition.steps.some(([phase]) => phase === warning.phase)) ??
    definitions[0];
  const active = row.status === "pending" || row.status === "running";
  const stageStatus = (steps: readonly PipelineProgressStep[]): RunStage["status"] => {
    if (steps.some((step) => step.status === "failed")) return "failed";
    if (steps.every((step) => step.status === "completed")) return "completed";
    const started = steps.some((step) => step.status !== "pending");
    if (active) return started ? "running" : "pending";
    if (row.status === "completed") return started ? "completed" : "skipped";
    if (row.status === "failed") return started ? "failed" : "pending";
    return "skipped";
  };
  return definitions.map((definition) => {
    const steps = definition.steps.map(([phase, key, label]): PipelineProgressStep => {
      const step = stored.get(phase)?.find((candidate) => candidate.key === key);
      return step === undefined
        ? { key, label, status: "pending", done: null, total: null, detail: "" }
        : { ...step, label };
    });
    const status = stageStatus(steps);
    return {
      key: definition.key,
      label: definition.label,
      title: definition.title,
      status,
      steps,
      warnings: row.warnings.filter((warning) => owner(warning) === definition),
    };
  });
};
