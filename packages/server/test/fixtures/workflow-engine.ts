import { Duration } from "effect";

import { makeWorkflowEngine } from "../../src/platform/workflow-engine.ts";

export const TestWorkflowEngineLive = makeWorkflowEngine({
  entityTerminationTimeout: Duration.millis(100),
});
