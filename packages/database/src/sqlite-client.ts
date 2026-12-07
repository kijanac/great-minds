import { Worker } from "node:worker_threads";

import { errorDetails } from "@great-minds/domain";
import { Cause, Effect, Exit, Queue, Ref, Scope, Stream } from "effect";
import type * as Reactivity from "effect/reactivity/Reactivity";
import * as Semaphore from "effect/Semaphore";
import * as Client from "effect/sql/SqlClient";
import type { Connection } from "effect/sql/SqlConnection";
import { classifySqliteError, SqlError } from "effect/sql/SqlError";
import * as Statement from "effect/sql/Statement";

type Mode = "all" | "raw" | "values";

type Reply =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: WorkerError };

type WorkerError = { readonly message: string; readonly errcode?: number };

type WorkerMessage =
  | Reply
  | { readonly ready: boolean; readonly error?: WorkerError }
  | { readonly notify: ReadonlyArray<string> };

const listeners = new Set<(keys: ReadonlyArray<string>) => void>();

export const onProgressKeys = (listener: (keys: ReadonlyArray<string>) => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

const sqlError = (error: WorkerError, message: string, operation: string) =>
  new SqlError({
    reason: classifySqliteError(
      Object.assign(new Error(error.message), error, { errno: error.errcode }),
      { message, operation },
    ),
  });

const bindable = (value: unknown) =>
  value instanceof Date
    ? value.toISOString()
    : typeof value === "boolean"
      ? value
        ? 1
        : 0
      : value;

type ConnectionOptions = {
  readonly extensions: ReadonlyArray<string>;
  readonly setup: ReadonlyArray<string>;
};

const workerUrl = new URL("./sqlite-worker.ts", import.meta.url);

const connect = (file: string, readonly: boolean, options: ConnectionOptions) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly worker: Worker; readonly connection: Connection }, SqlError>(
      (resume) => {
        const worker = new Worker(workerUrl, { workerData: { file, readonly, ...options } });
        const pending = new Map<number, (reply: Reply) => void>();
        let next = 0;
        let stopped: string | undefined;
        const failed = (sql: string) =>
          `Failed to execute statement on ${file.slice(file.lastIndexOf("/") + 1)}: ${sql.replace(/\s+/g, " ").slice(0, 160)}`;
        const send = (sql: string, params: ReadonlyArray<unknown>, mode: Mode, prepared: boolean) =>
          Effect.callback<unknown, SqlError>((done) => {
            if (stopped !== undefined) {
              done(Effect.fail(sqlError({ message: stopped }, failed(sql), "execute")));
              return;
            }
            const id = next++;
            pending.set(id, (reply) =>
              done(
                reply.ok
                  ? Effect.succeed(reply.result)
                  : Effect.fail(sqlError(reply.error, failed(sql), "execute")),
              ),
            );
            worker.postMessage({ id, sql, params: params.map(bindable), mode, prepared });
          });
        const rows = (sql: string, params: ReadonlyArray<unknown>, mode: Mode, prepared: boolean) =>
          Effect.flatMap(send(sql, params, mode, prepared), (result) =>
            Array.isArray(result)
              ? Effect.succeed(result)
              : Effect.die(new Error("the database connection's worker returned no rows")),
          );
        const connection: Connection = {
          execute: (sql, params, transformRows) =>
            transformRows
              ? Effect.map(rows(sql, params, "all", true), transformRows)
              : rows(sql, params, "all", true),
          executeRaw: (sql, params) => send(sql, params, "raw", true),
          executeValues: (sql, params) => rows(sql, params, "values", true),
          executeValuesUnprepared: (sql, params) => rows(sql, params, "values", false),
          executeUnprepared: (sql, params, transformRows) =>
            transformRows
              ? Effect.map(rows(sql, params ?? [], "all", false), transformRows)
              : rows(sql, params ?? [], "all", false),
          executeStream: () => Stream.die("streaming queries are not supported"),
        };
        const stop = (message: string) => {
          stopped ??= message;
          for (const settle of pending.values())
            settle({ id: -1, ok: false, error: { message: stopped } });
          pending.clear();
        };
        worker.on("error", (cause) =>
          stop(`the database connection's worker failed: ${errorDetails(cause).message}`),
        );
        worker.on("exit", (code) =>
          stop(`the database connection's worker stopped (exit code ${code})`),
        );
        worker.on("message", (message: WorkerMessage) => {
          if ("notify" in message) {
            for (const listener of listeners) listener(message.notify);
            return;
          }
          if ("ready" in message) {
            if (message.ready) {
              resume(Effect.succeed({ worker, connection }));
              return;
            }
            const failure = sqlError(
              message.error ?? { message: "unknown" },
              "Failed to open database",
              "connect",
            );
            resume(
              Effect.andThen(
                Effect.promise(() => worker.terminate()),
                Effect.fail(failure),
              ),
            );
            return;
          }
          const settle = pending.get(message.id);
          pending.delete(message.id);
          settle?.(message);
        });
      },
    ),
    ({ worker }) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            worker.once("exit", () => resolve());
            worker.postMessage({ close: true });
          }),
      ),
  ).pipe(Effect.map(({ connection }) => connection));

const compiler = Statement.makeCompilerSqlite();
const releaseSavepoint = (name: string) => `RELEASE SAVEPOINT ${name}`;
const spanAttributes: ReadonlyArray<readonly [string, unknown]> = [["db.system.name", "sqlite"]];

export const makeWriter = (options: {
  readonly filename: string;
  readonly extensions: ReadonlyArray<string>;
  readonly setup?: ReadonlyArray<string>;
}): Effect.Effect<Client.SqlClient, SqlError, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const connection = yield* connect(options.filename, false, {
      extensions: options.extensions,
      setup: options.setup ?? [],
    });
    return yield* Client.make({
      driver: "sqlite-node-worker",
      ...Client.makeSqliteAcquirers({
        connection: Effect.succeed(connection),
        semaphore: yield* Semaphore.make(1),
      }),
      compiler,
      beginTransaction: "BEGIN IMMEDIATE",
      releaseSavepoint,
      spanAttributes,
    });
  });

type Generation = {
  readonly idle: Queue.Queue<Connection, Cause.Done>;
  readonly scope: Scope.Closeable;
};

export type ReaderPool = {
  readonly client: Client.SqlClient;
  readonly renew: Effect.Effect<void, SqlError>;
};

export const makeReaderPool = (options: {
  readonly filename: string;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
  readonly setup: ReadonlyArray<string>;
}): Effect.Effect<ReaderPool, SqlError, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const slots = Array.from({ length: options.readers });
    const open = Effect.gen(function* () {
      const scope = yield* Scope.make();
      const idle = yield* Queue.bounded<Connection, Cause.Done>(options.readers);
      yield* Effect.forEach(
        slots,
        () =>
          Effect.flatMap(
            connect(options.filename, true, {
              extensions: options.extensions,
              setup: options.setup,
            }),
            (reader) => Queue.offer(idle, reader),
          ),
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Scope.provide(scope),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      );
      return { idle, scope } satisfies Generation;
    });
    const retire = (generation: Generation) =>
      Effect.andThen(
        Effect.forEach(slots, () => Queue.take(generation.idle), { discard: true }),
        Effect.andThen(Queue.end(generation.idle), Scope.close(generation.scope, Exit.void)),
      ).pipe(Effect.catchIf(Cause.isDone, () => Effect.void));
    const current = yield* Ref.make(yield* open);
    yield* Effect.addFinalizer(() =>
      Effect.flatMap(Ref.get(current), (generation) => Scope.close(generation.scope, Exit.void)),
    );
    const take: Effect.Effect<readonly [Generation, Connection]> = Effect.flatMap(
      Ref.get(current),
      (generation) =>
        Queue.take(generation.idle).pipe(
          Effect.map((reader) => [generation, reader] as const),
          Effect.catchIf(Cause.isDone, () => take),
        ),
    );
    const lease = Effect.acquireRelease(take, ([generation, reader]) =>
      Queue.offer(generation.idle, reader),
    ).pipe(Effect.map(([, reader]) => reader));
    const renewing = yield* Semaphore.make(1);
    const client = yield* Client.make({
      driver: "sqlite-node-worker",
      acquirer: lease,
      transactionAcquirer: lease,
      borrower: (f) => Effect.scoped(Effect.flatMap(lease, f)),
      compiler,
      beginTransaction: "BEGIN",
      releaseSavepoint,
      spanAttributes,
    });
    return {
      client,
      renew: Semaphore.withPermit(
        renewing,
        Effect.gen(function* () {
          const next = yield* open;
          yield* retire(yield* Ref.getAndSet(current, next));
        }),
      ),
    };
  });
