import { randomUUID } from "node:crypto";

import { holdFileLock } from "@great-minds/database";
import { Data, Effect, FileSystem, Path, PlatformError, type Scope, Semaphore } from "effect";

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
  override readonly message = `Another Great Minds process is already using the data folder ${this.directory}. Only one server can run on a data folder at a time.`;
}

const isReason = (reason: PlatformError.SystemErrorTag) => (error: unknown) =>
  PlatformError.isPlatformError(error) && error.reason._tag === reason;

const versionOf = (bytes: Uint8Array) => `sha256:${rawFileHash(bytes)}`;
const writerLockName = ".conversation-history.lock";

export const openLocalConditionalObjectStore = (
  directory: string,
): Effect.Effect<
  ConditionalObjectStore,
  LocalHistoryWriterBusy | StorageBackendError,
  Scope.Scope | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const mutex = yield* Semaphore.make(1);
    const prepared = Effect.gen(function* () {
      const root = yield* fs.realPath(directory);
      return { root, held: yield* holdFileLock(path.join(root, writerLockName)) };
    }).pipe(Effect.mapError((error) => storageBackendError("prepare", directory, error)));
    const { root, held } = yield* prepared;
    if (!held) return yield* new LocalHistoryWriterBusy({ directory: root });
    let closed = false;
    yield* Effect.addFinalizer(() =>
      mutex.withPermit(
        Effect.sync(() => {
          closed = true;
        }),
      ),
    );

    const sync = (target: string) =>
      Effect.scoped(Effect.flatMap(fs.open(target, { flag: "r" }), (file) => file.sync));

    const objectPath = (key: string, createParents: boolean) =>
      Effect.gen(function* () {
        if (closed) return yield* Effect.fail(new Error("Local history writer is closed"));
        const parts = key.split("/");
        if (
          parts.some(
            (part) => part === "" || part === "." || part === ".." || part.includes("\\"),
          ) ||
          parts[0] === writerLockName
        )
          return yield* Effect.fail(new Error("Invalid local history object key"));
        let parent = root;
        for (const part of parts.slice(0, -1)) {
          const child = path.join(parent, part);
          if (createParents) {
            yield* fs
              .makeDirectory(child, { mode: 0o700 })
              .pipe(Effect.catchIf(isReason("AlreadyExists"), () => Effect.void));
            yield* sync(parent);
          }
          if ((yield* fs.lstat(child)).type !== "Directory")
            return yield* Effect.fail(new Error("Invalid local history directory"));
          parent = child;
        }
        return path.join(parent, path.basename(key));
      });

    const currentBytes = (target: string): Effect.Effect<Uint8Array | null, unknown> =>
      fs.lstat(target).pipe(
        Effect.flatMap((details) =>
          details.type === "File"
            ? fs.readFile(target)
            : Effect.fail(new Error("Invalid local history object")),
        ),
        Effect.catchIf(isReason("NotFound"), () => Effect.succeed(null)),
      );

    const writeDurably = (target: string, bytes: Uint8Array) => {
      const temporary = path.join(
        path.dirname(target),
        `.${path.basename(target)}.${randomUUID()}.tmp`,
      );
      return Effect.scoped(
        Effect.flatMap(fs.open(temporary, { flag: "wx", mode: 0o600 }), (file) =>
          Effect.andThen(file.writeAll(bytes), file.sync),
        ),
      ).pipe(
        Effect.andThen(fs.rename(temporary, target)),
        Effect.andThen(sync(path.dirname(target))),
        Effect.ensuring(
          fs.remove(temporary).pipe(
            Effect.catchIf(isReason("NotFound"), () => Effect.void),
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
              const target = yield* objectPath(key, false);
              const bytes = yield* currentBytes(target);
              if (bytes === null) return null;
              yield* sync(target);
              yield* sync(path.dirname(target));
              return { bytes, version: versionOf(bytes) };
            }).pipe(
              Effect.catchIf(isReason("NotFound"), () => Effect.succeed(null)),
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
              const target = yield* objectPath(key, true);
              const current = yield* currentBytes(target);
              if ((current === null ? null : versionOf(current)) !== expectedVersion) return false;
              yield* writeDurably(target, bytes);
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
