import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { Data, Effect, type Scope, Semaphore } from "effect";

import { rawFileHash } from "../crypto.ts";
import {
  type ConditionalObjectStore,
  ObjectMissing,
  ObjectVersionConflict,
  type StorageBackendError,
  storageBackendError,
} from "./object-store.ts";

export class LocalHistoryWriterBusy extends Data.TaggedError("LocalHistoryWriterBusy")<{
  readonly directory: string;
}> {
  override get message() {
    return `Another Great Minds process is already using the data folder ${this.directory}. Only one server can run on a data folder at a time.`;
  }
}

const hasCode = (error: unknown, code: string) =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

const tryFs = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => error });

const unlessCode =
  <B>(code: string, fallback: B) =>
  (error: unknown) =>
    hasCode(error, code) ? Effect.succeed(fallback) : Effect.fail(error);

const sync = (path: string) =>
  Effect.acquireUseRelease(
    tryFs(() => open(path, "r")),
    (handle) => tryFs(() => handle.sync()),
    (handle) => Effect.promise(() => handle.close()),
  );

const versionOf = (bytes: Uint8Array) => `sha256:${rawFileHash(bytes)}`;
const writerLockName = ".conversation-history.lock";

export const openLocalConditionalObjectStore = (
  directory: string,
): Effect.Effect<
  ConditionalObjectStore,
  LocalHistoryWriterBusy | StorageBackendError,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const mutex = yield* Semaphore.make(1);
    const owner = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const { tryLock } = yield* tryFs(() => import("fs-native-extensions"));
        const root = yield* tryFs(() => realpath(directory));
        const lock = yield* tryFs(() =>
          open(
            join(root, writerLockName),
            constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
            0o600,
          ),
        );
        const held = yield* tryFs(() => lock.stat()).pipe(
          Effect.flatMap((details) =>
            details.isFile()
              ? Effect.succeed(tryLock(lock.fd))
              : Effect.fail(new Error("Invalid history lock file")),
          ),
          Effect.onError(() => Effect.promise(() => lock.close())),
        );
        return { root, lock, closed: false, held };
      }).pipe(
        Effect.mapError((error) => storageBackendError("prepare", directory, error)),
        Effect.flatMap((state) =>
          state.held
            ? Effect.succeed(state)
            : Effect.andThen(
                Effect.promise(() => state.lock.close()),
                Effect.fail(new LocalHistoryWriterBusy({ directory: state.root })),
              ),
        ),
      ),
      (state) =>
        mutex.withPermit(
          Effect.promise(async () => {
            state.closed = true;
            await state.lock.close();
          }),
        ),
    );

    const objectPath = (key: string, createParents: boolean) =>
      Effect.gen(function* () {
        if (owner.closed) return yield* Effect.fail(new Error("Local history writer is closed"));
        const parts = key.split("/");
        if (
          parts.some(
            (part) => part === "" || part === "." || part === ".." || part.includes("\\"),
          ) ||
          parts[0] === writerLockName
        )
          return yield* Effect.fail(new Error("Invalid local history object key"));
        let parent = owner.root;
        for (const part of parts.slice(0, -1)) {
          const child = join(parent, part);
          if (createParents) {
            yield* tryFs(() => mkdir(child, { mode: 0o700 })).pipe(
              Effect.asVoid,
              Effect.catch(unlessCode("EEXIST", undefined)),
            );
            yield* sync(parent);
          }
          const details = yield* tryFs(() => lstat(child));
          if (!details.isDirectory() || details.isSymbolicLink())
            return yield* Effect.fail(new Error("Invalid local history directory"));
          parent = child;
        }
        return join(parent, basename(key));
      });

    const currentBytes = (path: string): Effect.Effect<Uint8Array | null, unknown> =>
      tryFs(() => lstat(path)).pipe(
        Effect.flatMap((details) =>
          details.isFile() && !details.isSymbolicLink()
            ? tryFs(() => readFile(path))
            : Effect.fail(new Error("Invalid local history object")),
        ),
        Effect.catch(unlessCode("ENOENT", null)),
      );

    const writeDurably = (path: string, bytes: Uint8Array) => {
      const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
      return Effect.acquireUseRelease(
        tryFs(() => open(temporary, "wx", 0o600)),
        (handle) =>
          tryFs(async () => {
            await handle.writeFile(bytes);
            await handle.sync();
          }),
        (handle) => Effect.promise(() => handle.close()),
      ).pipe(
        Effect.andThen(tryFs(() => rename(temporary, path))),
        Effect.andThen(sync(dirname(path))),
        Effect.ensuring(
          tryFs(() => unlink(temporary)).pipe(
            Effect.catch(unlessCode("ENOENT", undefined)),
            Effect.orDie,
          ),
        ),
      );
    };

    return {
      getVersioned: (key) =>
        mutex.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const path = yield* objectPath(key, false);
              const bytes = yield* currentBytes(path);
              if (bytes === null) return null;
              yield* sync(path);
              yield* sync(dirname(path));
              return { bytes, version: versionOf(bytes) };
            }).pipe(
              Effect.catch(unlessCode("ENOENT", null)),
              Effect.mapError((error) => storageBackendError("read", key, error)),
              Effect.flatMap((object) =>
                object === null ? Effect.fail(new ObjectMissing({ key })) : Effect.succeed(object),
              ),
            ),
          ),
        ),
      putIfVersion: (key, expectedVersion, bytes) =>
        mutex.withPermit(
          Effect.uninterruptible(
            Effect.gen(function* () {
              const path = yield* objectPath(key, true);
              const current = yield* currentBytes(path);
              if ((current === null ? null : versionOf(current)) !== expectedVersion) return false;
              yield* writeDurably(path, bytes);
              return true;
            }).pipe(
              Effect.mapError((error) => storageBackendError("write", key, error)),
              Effect.flatMap((written) =>
                written ? Effect.void : Effect.fail(new ObjectVersionConflict({ key })),
              ),
            ),
          ),
        ),
    } satisfies ConditionalObjectStore;
  });
