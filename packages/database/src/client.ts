import { SqliteClient } from "@effect/sql-sqlite-node/SqliteClient";
import {
  EffectDrizzleError,
  EffectDrizzleQueryError,
  EffectTransactionRollbackError,
} from "drizzle-orm/effect-core/errors";
import * as SqliteDrizzle from "drizzle-orm/effect-sqlite-node";
import { Context, Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlError } from "effect/sql/SqlError";

import type { Uuid } from "@great-minds/domain";

import type { ReaderPool } from "./sqlite-client.ts";

export type DrizzleClient = Effect.Success<ReturnType<typeof SqliteDrizzle.makeWithDefaults>>;
export type TransactionClient = Parameters<Parameters<DrizzleClient["transaction"]>[0]>[0];
export type DatabaseInfraError =
  | SqlError
  | EffectDrizzleError
  | EffectDrizzleQueryError
  | EffectTransactionRollbackError;

type InfraErrorIn<E> = Extract<E, DatabaseInfraError>;

const isInfraError = <E>(error: E): error is InfraErrorIn<E> =>
  error instanceof SqlError ||
  error instanceof EffectDrizzleError ||
  error instanceof EffectDrizzleQueryError ||
  error instanceof EffectTransactionRollbackError;

const stripInfraErrors = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.catchIf(
      (error: E): error is InfraErrorIn<E> => isInfraError(error),
      (error) => Effect.die(error),
    ),
  );

export type ReadClient = Pick<
  DrizzleClient,
  "select" | "selectDistinct" | "$count" | "$with" | "query" | "all" | "get" | "values"
>;

export type DatabaseHandle = {
  readonly query: <A, R>(
    f: (db: ReadClient) => Effect.Effect<A, DatabaseInfraError, R>,
  ) => Effect.Effect<A, never, R>;
  readonly write: <A, R>(
    f: (db: DrizzleClient) => Effect.Effect<A, DatabaseInfraError, R>,
  ) => Effect.Effect<A, never, R>;
  readonly transaction: <A, E, R>(
    f: (tx: TransactionClient) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, Exclude<E | SqlError, InfraErrorIn<E | SqlError>>, R>;
};

export type VaultDatabase = DatabaseHandle & {
  readonly vaultId: Uuid;
  readonly quantizeSearchIndex: Effect.Effect<void>;
};

export const drizzleOn = (client: SqlClient.SqlClient) =>
  SqliteDrizzle.makeWithDefaults().pipe(
    Effect.provideService(SqliteClient, client as unknown as SqliteClient),
  );

export const makeDatabaseHandle = (writer: SqlClient.SqlClient, readers: ReaderPool) =>
  Effect.gen(function* () {
    const client = yield* drizzleOn(writer);
    const reader: ReadClient = yield* drizzleOn(readers.client);
    return {
      query: <A, E, R>(f: (db: ReadClient) => Effect.Effect<A, E, R>) =>
        stripInfraErrors(
          Effect.flatMap(Effect.serviceOption(writer.transactionService), (open) =>
            f(Option.isSome(open) ? client : reader),
          ),
        ),
      write: <A, E, R>(f: (db: DrizzleClient) => Effect.Effect<A, E, R>) =>
        stripInfraErrors(f(client)),
      transaction: <A, E, R>(f: (tx: TransactionClient) => Effect.Effect<A, E, R>) =>
        stripInfraErrors(client.transaction(f)),
    } satisfies DatabaseHandle;
  });

export const makeVaultDatabase = (
  vaultId: Uuid,
  writer: SqlClient.SqlClient,
  readers: ReaderPool,
) =>
  Effect.map(makeDatabaseHandle(writer, readers), (handle): VaultDatabase => ({
    ...handle,
    vaultId,
    quantizeSearchIndex: Effect.andThen(
      writer.unsafe("select vector_quantize('search_index', 'embedding')"),
      writer.unsafe("pragma optimize"),
    ).pipe(Effect.andThen(readers.renew), Effect.orDie),
  }));

export class AccountDatabase extends Context.Service<AccountDatabase, DatabaseHandle>()(
  "@great-minds/database/AccountDatabase",
) {}
