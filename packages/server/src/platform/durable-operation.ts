import { Effect, type Schema } from "effect";
import type * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

export const workflowHandle = <
  Tag extends string,
  Payload extends Workflow.AnyStructSchema,
  Success extends Schema.Top,
  Error extends Schema.Top,
>(
  workflow: Workflow.Workflow<Tag, Payload, Success, Error>,
) =>
  Effect.gen(function* () {
    const engine = yield* WorkflowEngine.WorkflowEngine;
    const withEngine = Effect.provideService(WorkflowEngine.WorkflowEngine, engine);
    type Input = Payload["~type.make.in"];
    return {
      start: (payload: Input) => workflow.execute(payload, { discard: true }).pipe(withEngine),
      poll: (payload: Input) =>
        workflow.executionId(payload).pipe(
          Effect.flatMap((executionId) => workflow.poll(executionId)),
          withEngine,
        ),
      resume: (payload: Input) =>
        workflow.executionId(payload).pipe(
          Effect.flatMap((executionId) => workflow.resume(executionId)),
          withEngine,
        ),
      interrupt: (payload: Input) =>
        workflow
          .executionId(payload)
          .pipe(Effect.flatMap((executionId) => engine.interruptUnsafe(workflow, executionId))),
    };
  });
