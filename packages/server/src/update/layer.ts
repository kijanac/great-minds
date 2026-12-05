import { Layer } from "effect";

import { AttentionServiceLive } from "./attention.ts";
import {
  CompileIntentReconcilerLive,
  CompileIntentReconcilerLoopLive,
  CompileWorkflowLive,
} from "./compile-intents.ts";
import { CompilePhasesLive } from "./compile-phases.ts";
import { JobsServiceLive } from "./jobs.ts";
import { RunSettlementLoopLive } from "./run-settlement.ts";

export const UpdateLive = Layer.mergeAll(
  JobsServiceLive,
  AttentionServiceLive,
  CompileWorkflowLive.pipe(Layer.provide(CompilePhasesLive)),
);

export const UpdateLoopsLive = Layer.mergeAll(
  CompileIntentReconcilerLoopLive.pipe(Layer.provide(CompileIntentReconcilerLive)),
  RunSettlementLoopLive,
);
