import { SqliteClient } from "@effect/sql-sqlite-node/SqliteClient";
import {
  EffectDrizzleError,
  EffectDrizzleQueryError,
  EffectTransactionRollbackError,
} from "drizzle-orm/effect-core/errors";
import * as SqliteDrizzle from "drizzle-orm/effect-sqlite-node";
import { Context, Effect, Layer } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError } from "effect/sql/SqlError";

export type DrizzleClient = Effect.Success<ReturnType<typeof SqliteDrizzle.makeWithDefaults>>;
export type TransactionClient = Parameters<Parameters<DrizzleClient["transaction"]>[0]>[0];
export type DatabaseInfraError =
  | SqlError
  | EffectDrizzleError
  | EffectDrizzleQueryError
  | EffectTransactionRollbackError;

const isInfraError = (error: unknown): error is DatabaseInfraError =>
  error instanceof SqlError ||
  error instanceof EffectDrizzleError ||
  error instanceof EffectDrizzleQueryError ||
  error instanceof EffectTransactionRollbackError;

const stripInfraErrors = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, DatabaseInfraError>, R> =>
  effect.pipe(Effect.catchIf(isInfraError, Effect.die)) as Effect.Effect<
    A,
    Exclude<E, DatabaseInfraError>,
    R
  >;

type DatabaseShape = {
  readonly query: <A, R>(
    f: (db: DrizzleClient) => Effect.Effect<A, DatabaseInfraError, R>,
  ) => Effect.Effect<A, never, R>;
  readonly transaction: <A, E, R>(
    f: (tx: TransactionClient) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, Exclude<E, DatabaseInfraError>, R>;
};

export class Database extends Context.Service<Database, DatabaseShape>()(
  "@great-minds/database/Database",
) {}

export const drizzleOn = (client: SqlClient.SqlClient) =>
  SqliteDrizzle.makeWithDefaults().pipe(
    Effect.provideService(SqliteClient, client as SqliteClient),
  );

export const DatabaseLive = Layer.effect(
  Database,
  Effect.gen(function* () {
    const client = yield* drizzleOn(yield* SqlClient.SqlClient);
    return {
      query: <A, E, R>(f: (db: DrizzleClient) => Effect.Effect<A, E, R>) =>
        stripInfraErrors(f(client)),
      transaction: <A, E, R>(f: (tx: TransactionClient) => Effect.Effect<A, E, R>) =>
        stripInfraErrors(client.transaction(f)),
    };
  }),
);
