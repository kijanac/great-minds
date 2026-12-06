import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Uuid } from "@great-minds/domain";
import { Effect, Layer, Schema } from "effect";

import { AppConfigLive } from "../../src/platform/config.ts";
import { ClockLive } from "../../src/platform/clock.ts";
import {
  makeCompileCanceller,
  CompileWorkflow,
  CompileWorkflowLive,
} from "../../src/update/compile-intents.ts";
import { COMPILE_STEP_LABELS } from "../../src/update/compile-contract.ts";
import { CompilePhases } from "../../src/update/compile-phases.ts";
import { DatabaseConnectionLive } from "../../src/platform/db.ts";
import { StructuredLoggerLive } from "../../src/platform/logging.ts";
import {
  PipelineRunsService,
  PipelineRunsServiceLive,
  progressSteps,
} from "../../src/runs/pipeline-runs.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";

const mode = process.argv[2] as "pause" | "resume" | "cancel" | undefined;
const intentIdInput = process.argv[3];
const vaultIdInput = process.argv[4];
const runIdInput = process.argv[5];
const markerDir = process.argv[6];
if (
  mode === undefined ||
  intentIdInput === undefined ||
  vaultIdInput === undefined ||
  runIdInput === undefined ||
  markerDir === undefined
) {
  throw new Error("mode, intent id, vault id, run id, and marker directory are required");
}
const intentId = Schema.decodeUnknownSync(Uuid)(intentIdInput);
const vaultId = Schema.decodeUnknownSync(Uuid)(vaultIdInput);
const runId = Schema.decodeUnknownSync(Uuid)(runIdInput);

const marker = (name: string, options?: { flag: "wx" }) =>
  Effect.tryPromise(() => writeFile(join(markerDir, name), name, options)).pipe(Effect.orDie);

const PhasesLive = Layer.effect(
  CompilePhases,
  Effect.gen(function* () {
    const pipeline = yield* PipelineRunsService;
    return {
      ingest: () =>
        marker("ingest", { flag: "wx" }).pipe(
          Effect.tap(() => Effect.sync(() => console.log("COMPILE ingest executed"))),
        ),
      index: () =>
        marker("index", { flag: "wx" }).pipe(
          Effect.tap(() => Effect.sync(() => console.log("COMPILE index executed"))),
        ),
      extract: (_vaultId, pipelineRunId) =>
        marker("extract-started").pipe(
          Effect.tap(() => Effect.sync(() => console.log("COMPILE extract started"))),
          Effect.andThen(
            mode === "resume"
              ? Effect.gen(function* () {
                  const failure = Object.assign(new Error("resume seam"), { name: "ResumeSeam" });
                  yield* pipeline.failStage(
                    vaultId,
                    pipelineRunId,
                    {
                      phase: "extract",
                      steps: progressSteps(COMPILE_STEP_LABELS.extract, "extract_cards", {
                        failed: new Set(["extract_cards"]),
                        details: { extract_cards: failure.message },
                      }),
                    },
                    failure.message,
                  );
                  return yield* Effect.die(failure);
                })
              : Effect.sleep("60 seconds"),
          ),
        ),
      abstract: () => Effect.die("abstract unexpectedly reached"),
      derive: () => Effect.die("derive unexpectedly reached"),
      render: () => Effect.die("render unexpectedly reached"),
      verify: () => Effect.die("verify unexpectedly reached"),
      publish: () => Effect.die("publish unexpectedly reached"),
    };
  }),
);

const BaseLive = Layer.mergeAll(
  DatabaseConnectionLive.pipe(Layer.provideMerge(AppConfigLive)),
  ClockLive,
  StructuredLoggerLive,
);
const PipelineLive = PipelineRunsServiceLive.pipe(Layer.provideMerge(BaseLive));
const PhasesProvidedLive = PhasesLive.pipe(Layer.provideMerge(PipelineLive));
const EngineLive = TestWorkflowEngineLive.pipe(Layer.provideMerge(BaseLive));
const HandlersLive = CompileWorkflowLive.pipe(
  Layer.provideMerge(PhasesProvidedLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(EngineLive),
);
const MainLive = Layer.mergeAll(
  HandlersLive.pipe(Layer.provideMerge(EngineLive)),
  PipelineLive,
  BaseLive,
);
const payload = { intentId, vaultId, pipelineRunId: runId };

if (mode === "cancel") {
  const executionId = await Effect.runPromise(
    Effect.gen(function* () {
      const executionId = yield* CompileWorkflow.execute(payload, { discard: true });
      yield* Effect.tryPromise(async () => {
        const deadline = Date.now() + 20_000;
        while (Date.now() < deadline) {
          try {
            await readFile(join(markerDir, "extract-started"));
            return;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        throw new Error("extract activity did not start");
      });
      yield* (yield* makeCompileCanceller)(vaultId, intentId);
      return executionId;
    }).pipe(Effect.provide(MainLive)),
  );
  console.log(`COMPILE cancelled execution=${executionId}`);
} else {
  const result = await Effect.runPromise(
    Effect.result(CompileWorkflow.execute(payload)).pipe(Effect.provide(MainLive)),
  );
  console.log(`COMPILE result=${result._tag}`);
  if (result._tag === "Failure") console.log(`COMPILE failure=${JSON.stringify(result.failure)}`);
}
