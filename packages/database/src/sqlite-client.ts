import { Worker } from "node:worker_threads";

import { Effect, Queue, Stream } from "effect";
import type * as Reactivity from "effect/reactivity/Reactivity";
import type * as Scope from "effect/Scope";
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
        const send = (sql: string, params: ReadonlyArray<unknown>, mode: Mode, prepared: boolean) =>
          Effect.callback<never, SqlError>((done) => {
            if (stopped !== undefined) {
              done(
                Effect.fail(
                  sqlError({ message: stopped }, "Failed to execute statement", "execute"),
                ),
              );
              return;
            }
            const id = next++;
            pending.set(id, (reply) =>
              done(
                reply.ok
                  ? Effect.succeed(reply.result as never)
                  : Effect.fail(sqlError(reply.error, "Failed to execute statement", "execute")),
              ),
            );
            worker.postMessage({ id, sql, params: params.map(bindable), mode, prepared });
          });
        const connection: Connection = {
          execute: (sql, params, transformRows) =>
            transformRows
              ? Effect.map(send(sql, params, "all", true), transformRows)
              : send(sql, params, "all", true),
          executeRaw: (sql, params) => send(sql, params, "raw", true),
          executeValues: (sql, params) => send(sql, params, "values", true),
          executeValuesUnprepared: (sql, params) => send(sql, params, "values", false),
          executeUnprepared: (sql, params, transformRows) =>
            transformRows
              ? Effect.map(send(sql, params ?? [], "all", false), transformRows)
              : send(sql, params ?? [], "all", false),
          executeStream: () => Stream.die("streaming queries are not supported"),
        };
        const stop = (message: string) => {
          stopped ??= message;
          for (const settle of pending.values())
            settle({ id: -1, ok: false, error: { message: stopped } });
          pending.clear();
        };
        worker.on("error", (cause) =>
          stop(`the database connection's worker failed: ${String(cause)}`),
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

export const makeReaders = (options: {
  readonly filename: string;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
  readonly setup: ReadonlyArray<string>;
}): Effect.Effect<Client.SqlClient, SqlError, Scope.Scope | Reactivity.Reactivity> =>
  Effect.gen(function* () {
    const idle = yield* Queue.bounded<Connection>(options.readers);
    yield* Effect.forEach(
      Array.from({ length: options.readers }),
      () =>
        Effect.flatMap(
          connect(options.filename, true, { extensions: options.extensions, setup: options.setup }),
          (reader) => Queue.offer(idle, reader),
        ),
      { discard: true },
    );
    const lease = Effect.acquireRelease(Queue.take(idle), (reader) => Queue.offer(idle, reader));
    return yield* Client.make({
      driver: "sqlite-node-worker",
      acquirer: lease,
      transactionAcquirer: lease,
      borrower: (f) =>
        Effect.acquireUseRelease(Queue.take(idle), f, (reader) => Queue.offer(idle, reader)),
      compiler,
      beginTransaction: "BEGIN",
      releaseSavepoint,
      spanAttributes,
    });
  });
