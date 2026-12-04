import { access, mkdir, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { Effect } from "effect";

import { ObjectMissing, type ObjectStore, storageBackendError } from "./object-store.ts";

const isNodeMissing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";

const isWithinRoot = (root: string, child: string) => {
  const rel = relative(root, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const resolveKey = (root: string, key: string) => {
  const path = resolve(root, key);
  return isWithinRoot(root, path)
    ? Effect.succeed(path)
    : Effect.die(new Error(`Object key escapes storage root: ${key}`));
};

const fsAt = <A>(root: string, key: string, run: (path: string) => Promise<A>) =>
  Effect.flatMap(resolveKey(root, key), (path) =>
    Effect.tryPromise({ try: () => run(path), catch: (error) => error }),
  );

export const makeLocalObjectStore = (directory: string): ObjectStore => {
  const root = resolve(directory);
  return {
    get: (key) =>
      fsAt(root, key, (path) => readFile(path)).pipe(
        Effect.mapError((error) =>
          isNodeMissing(error)
            ? new ObjectMissing({ key })
            : storageBackendError("read", key, error),
        ),
      ),
    put: (key, bytes) =>
      fsAt(root, key, async (path) => {
        await mkdir(resolve(path, ".."), { recursive: true });
        await writeFile(path, bytes);
      }).pipe(Effect.mapError((error) => storageBackendError("write", key, error))),
    remove: (key) =>
      fsAt(root, key, (path) => unlink(path)).pipe(
        Effect.catch((error) =>
          isNodeMissing(error)
            ? Effect.void
            : Effect.fail(storageBackendError("delete", key, error)),
        ),
      ),
    removePrefix: (prefix) =>
      fsAt(root, prefix, (path) => rm(path, { recursive: true, force: true })).pipe(
        Effect.mapError((error) => storageBackendError("delete", prefix, error)),
      ),
    list: (prefix, recursive) =>
      fsAt(root, prefix, (path) => readdir(path, { recursive })).pipe(
        Effect.catch((error) =>
          isNodeMissing(error)
            ? Effect.succeed([])
            : Effect.fail(storageBackendError("list", prefix, error)),
        ),
        Effect.map((entries) => entries.map((entry) => ({ key: `${prefix}${entry}`, etag: null }))),
      ),
    exists: (key) =>
      fsAt(root, key, (path) => access(path)).pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            isNodeMissing(error)
              ? Effect.succeed(false)
              : Effect.fail(storageBackendError("exists", key, error)),
          onSuccess: () => Effect.succeed(true),
        }),
      ),
  };
};

export const pruneLocalStaging = (directory: string, expiresBefore: number) => {
  const root = resolve(directory);

  const tryFs = <A>(run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: (error) => error });

  const removeIfExpired = (path: string) =>
    tryFs(() => stat(path)).pipe(
      Effect.flatMap((details) =>
        details.mtimeMs < expiresBefore ? tryFs(() => unlink(path)) : Effect.void,
      ),
      Effect.catch((error) => (isNodeMissing(error) ? Effect.void : Effect.fail(error))),
    );

  const pruneEntry = (
    parent: string,
    entry: { name: string; isDirectory(): boolean; isFile(): boolean },
  ) => {
    const child = resolve(parent, entry.name);
    if (entry.isDirectory()) return pruneDirectory(child);
    if (entry.isFile()) return removeIfExpired(child);
    return Effect.void;
  };

  const pruneDirectory = (path: string): Effect.Effect<void, unknown> =>
    tryFs(() => readdir(path, { withFileTypes: true })).pipe(
      Effect.flatMap((entries) =>
        Effect.forEach(entries, (entry) => pruneEntry(path, entry), {
          concurrency: "unbounded",
          discard: true,
        }),
      ),
    );

  return pruneDirectory(resolve(root, "staging")).pipe(
    Effect.catch((error) =>
      isNodeMissing(error)
        ? Effect.void
        : Effect.fail(storageBackendError("delete", "staging/", error)),
    ),
  );
};
