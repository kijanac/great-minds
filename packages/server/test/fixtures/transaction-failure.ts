import type { DatabaseHandle } from "@great-minds/database";
import { Effect } from "effect";

export const failTransactions = (
  db: DatabaseHandle,
  fault: Error,
  phase: "rollback" | "lost-ack",
): DatabaseHandle => ({
  ...db,
  transaction: (run) =>
    phase === "lost-ack"
      ? Effect.gen(function* () {
          yield* db.transaction(run);
          return yield* Effect.die(fault);
        })
      : db.transaction((tx) =>
          Effect.gen(function* () {
            yield* run(tx);
            return yield* Effect.die(fault);
          }),
        ),
});
