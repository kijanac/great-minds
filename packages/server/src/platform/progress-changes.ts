import { onProgressKeys } from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { Context, Effect, Layer, Queue, type Scope } from "effect";

type ProgressChangesShape = {
  readonly subscribe: (
    table: "pipeline_runs" | "replies",
    member: { readonly userId: Uuid; readonly vaultId: Uuid },
    id: Uuid,
  ) => Effect.Effect<Queue.Dequeue<void>, never, Scope.Scope>;
};

export class ProgressChanges extends Context.Service<ProgressChanges, ProgressChangesShape>()(
  "@great-minds/server/ProgressChanges",
) {}

const makeProgressChanges = Effect.gen(function* () {
  const subscribers = new Map<Queue.Enqueue<void>, readonly string[]>();
  const stop = onProgressKeys((keys) => {
    for (const [queue, wanted] of subscribers) {
      if (keys.some((key) => wanted.includes(key))) Queue.offerUnsafe(queue, undefined);
    }
  });
  yield* Effect.addFinalizer(() => Effect.sync(stop));

  return {
    subscribe: (table, { userId, vaultId }, id) =>
      Effect.acquireRelease(
        Effect.map(Queue.dropping<void>(1), (queue) => {
          subscribers.set(queue, [
            `${table}:${id}`,
            `vaults:${vaultId}`,
            `vault_memberships:${vaultId}:${userId}`,
          ]);
          return queue;
        }),
        (queue) => Effect.sync(() => subscribers.delete(queue)),
      ),
  } satisfies ProgressChangesShape;
});

export const ProgressChangesLive = Layer.effect(ProgressChanges, makeProgressChanges);
