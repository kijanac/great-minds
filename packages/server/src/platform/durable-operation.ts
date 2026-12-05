import type { VaultDatabase, VaultFiles } from "@great-minds/database";
import {
  causeDetails,
  causeFields,
  failedCause,
  formatError,
  unlessInterrupted,
} from "@great-minds/domain";
import { Cause, type Duration, Effect, Layer, Option, type Schema } from "effect";
import * as DurableDeferred from "effect/workflow/DurableDeferred";
import type * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

import { StructuredLogger } from "./logging.ts";

export type WorkflowStatus =
  | { readonly _tag: "Missing" }
  | { readonly _tag: "Suspended" }
  | { readonly _tag: "Ended"; readonly failure: string | undefined };

const workflowStatus = (
  result: Option.Option<Workflow.Result<unknown, unknown>>,
): WorkflowStatus => {
  if (Option.isNone(result)) return { _tag: "Missing" };
  if (result.value._tag === "Suspended") return { _tag: "Suspended" };
  return {
    _tag: "Ended",
    failure: failedCause(result.value.exit).pipe(
      Option.map((cause) => formatError(causeDetails(cause))),
      Option.getOrUndefined,
    ),
  };
};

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
      status: (payload: Input) =>
        workflow.executionId(payload).pipe(
          Effect.flatMap((executionId) => workflow.poll(executionId)),
          Effect.map(workflowStatus),
          withEngine,
        ),
      resume: (payload: Input) =>
        workflow.executionId(payload).pipe(
          Effect.flatMap((executionId) => workflow.resume(executionId)),
          withEngine,
        ),
      signal: (deferred: DurableDeferred.DurableDeferred<Schema.Void>, payload: Input) =>
        workflow.executionId(payload).pipe(
          Effect.flatMap((executionId) =>
            DurableDeferred.succeed(deferred, {
              token: DurableDeferred.tokenFromExecutionId(deferred, { workflow, executionId }),
              value: undefined,
            }),
          ),
          withEngine,
        ),
      interrupt: (payload: Input) =>
        workflow
          .executionId(payload)
          .pipe(Effect.flatMap((executionId) => engine.interruptUnsafe(workflow, executionId))),
    };
  });

export const deferOnFailure =
  <B>(
    logger: StructuredLogger["Service"],
    event: string,
    fields: Record<string, string>,
    fallback: B,
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause(
        unlessInterrupted((cause: Cause.Cause<E>) =>
          logger.warn(event, { ...fields, ...causeFields(cause) }).pipe(Effect.as(fallback)),
        ),
      ),
    );

export const dispatcher = <Item, R1, R2>(options: {
  readonly logger: StructuredLogger["Service"];
  readonly deferredEvent: string;
  readonly fields: (item: Item) => Record<string, string>;
  readonly start: (item: Item) => Effect.Effect<unknown, never, R1>;
  readonly markDispatched: (item: Item) => Effect.Effect<unknown, never, R2>;
}) => {
  const dispatch = (item: Item) =>
    Effect.andThen(options.start(item), options.markDispatched(item)).pipe(Effect.asVoid);
  return {
    dispatch,
    dispatchBestEffort: (item: Item) =>
      dispatch(item).pipe(
        deferOnFailure(options.logger, options.deferredEvent, options.fields(item), undefined),
      ),
  };
};

export const settleLost = <A, E0, R0, E1, R1, E2, R2, E3, R3>(options: {
  readonly status: Effect.Effect<WorkflowStatus, E0, R0>;
  readonly onMissing: Effect.Effect<A, E1, R1>;
  readonly onSuspended: Effect.Effect<A, E2, R2>;
  readonly onEnded: (failure: string | undefined) => Effect.Effect<A, E3, R3>;
}) =>
  Effect.flatMap(options.status, (status): Effect.Effect<A, E1 | E2 | E3, R1 | R2 | R3> =>
    status._tag === "Missing"
      ? options.onMissing
      : status._tag === "Suspended"
        ? options.onSuspended
        : options.onEnded(status.failure),
  );

export const reconcileVaults = <Item, R1, R2>(
  vaultFiles: VaultFiles["Service"],
  options: {
    readonly pending: (db: VaultDatabase) => Effect.Effect<readonly Item[], never, R1>;
    readonly handle: (db: VaultDatabase, item: Item) => Effect.Effect<unknown, never, R2>;
    readonly concurrency: number;
  },
) =>
  Effect.gen(function* () {
    let attempted = 0;
    for (const db of yield* vaultFiles.all) {
      const items = yield* options.pending(db);
      yield* Effect.forEach(items, (item) => options.handle(db, item), {
        concurrency: options.concurrency,
        discard: true,
      });
      attempted += items.length;
    }
    return attempted;
  });

const backgroundLoop = <E, R>(options: {
  readonly failureEvent: string;
  readonly interval: Duration.Input;
  readonly tick: Effect.Effect<unknown, E, R>;
}) =>
  Effect.gen(function* () {
    const logger = yield* StructuredLogger;
    const tick = options.tick.pipe(
      Effect.catchCause((cause) =>
        logger.warn(options.failureEvent, { error_message: Cause.pretty(cause) }),
      ),
    );
    yield* tick;
    yield* Effect.forkScoped(
      Effect.forever(Effect.sleep(options.interval).pipe(Effect.andThen(tick))),
    );
  });

export const reconcilerLoop = <E, R>(options: {
  readonly failureEvent: string;
  readonly interval: Duration.Input;
  readonly tick: Effect.Effect<unknown, E, R>;
}) => Layer.effectDiscard(backgroundLoop(options));
