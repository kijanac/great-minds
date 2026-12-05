import { Effect, FileSystem, Option, Path, type PlatformError } from "effect";

import { ObjectMissing, type ObjectStore, storageBackendError } from "./object-store.ts";

const isMissing = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const resolveKey = (path: Path.Path, root: string, key: string) =>
  Option.match(path.resolveWithin(root, key), {
    onNone: () => Effect.die(new Error(`Object key escapes storage root: ${key}`)),
    onSome: Effect.succeed,
  });

export const makeLocalObjectStore = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.resolve(directory);
    const at = <A>(
      key: string,
      run: (file: string) => Effect.Effect<A, PlatformError.PlatformError>,
    ) => Effect.flatMap(resolveKey(path, root, key), run);
    return {
      get: (key) =>
        at(key, (file) => fs.readFile(file)).pipe(
          Effect.mapError((error) =>
            isMissing(error) ? new ObjectMissing({ key }) : storageBackendError("read", key, error),
          ),
        ),
      put: (key, bytes) =>
        at(key, (file) =>
          fs
            .makeDirectory(path.dirname(file), { recursive: true })
            .pipe(Effect.andThen(fs.writeFile(file, bytes))),
        ).pipe(Effect.mapError((error) => storageBackendError("write", key, error))),
      remove: (key) =>
        at(key, (file) => fs.remove(file)).pipe(
          Effect.catch((error) =>
            isMissing(error) ? Effect.void : Effect.fail(storageBackendError("delete", key, error)),
          ),
        ),
      removePrefix: (prefix) =>
        at(prefix, (file) => fs.remove(file, { recursive: true, force: true })).pipe(
          Effect.mapError((error) => storageBackendError("delete", prefix, error)),
        ),
      list: (prefix, recursive) =>
        at(prefix, (file) => fs.readDirectory(file, { recursive })).pipe(
          Effect.catch((error) =>
            isMissing(error)
              ? Effect.succeed([])
              : Effect.fail(storageBackendError("list", prefix, error)),
          ),
          Effect.map((entries) =>
            entries.map((entry) => ({ key: `${prefix}${entry}`, etag: null })),
          ),
        ),
      exists: (key) =>
        at(key, (file) => fs.exists(file)).pipe(
          Effect.mapError((error) => storageBackendError("exists", key, error)),
        ),
    } satisfies ObjectStore;
  });

export const pruneLocalStaging = (directory: string, expiresBefore: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;

    const removeIfExpired = (file: string) =>
      fs.stat(file).pipe(
        Effect.flatMap((details) =>
          Option.exists(details.mtime, (mtime) => mtime.getTime() < expiresBefore)
            ? fs.remove(file)
            : Effect.void,
        ),
        Effect.catch((error) => (isMissing(error) ? Effect.void : Effect.fail(error))),
      );

    const pruneDirectory = (parent: string): Effect.Effect<void, PlatformError.PlatformError> =>
      fs.readDirectoryEntries(parent).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(
            entries,
            (entry) => {
              const child = path.join(parent, entry.name);
              if (entry.type === "Directory") return pruneDirectory(child);
              if (entry.type === "File") return removeIfExpired(child);
              return Effect.void;
            },
            { concurrency: "unbounded", discard: true },
          ),
        ),
      );

    return yield* pruneDirectory(path.join(path.resolve(directory), "staging")).pipe(
      Effect.catch((error) =>
        isMissing(error)
          ? Effect.void
          : Effect.fail(storageBackendError("delete", "staging/", error)),
      ),
    );
  });
