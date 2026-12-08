import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";

import { Deferred, Effect, Exit, Fiber, FileSystem, Layer, PlatformError, Scope } from "effect";
import { beforeEach, describe, expect, it } from "vitest";

import { NodeFilesLive } from "../src/platform/node-files.ts";
import { openLocalConditionalObjectStore } from "../src/platform/storage/local-conditional-object-store.ts";
import type { ConditionalObjectStore } from "../src/platform/storage/object-store.ts";
import {
  expectBytes,
  expectFailure,
  failure,
  temporaryDirectory,
} from "./fixtures/history-storage.ts";

const key = "sessions/test.jsonl";
const encode = (text: string) => new TextEncoder().encode(text);
const diskFailure = () =>
  PlatformError.systemError({ _tag: "Unknown", module: "test", method: "disk" });
type Rename = (from: string, to: string) => Effect.Effect<void, PlatformError.PlatformError>;
const faults = {
  renames: 0,
  rename: undefined as Rename | undefined,
  failSync: (_: string) => false,
};

const FaultyFilesLive = Layer.effect(
  FileSystem.FileSystem,
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return FileSystem.FileSystem.of({
      ...files,
      rename: (from, to) =>
        Effect.suspend(() => {
          const once = faults.rename;
          faults.rename = undefined;
          faults.renames += 1;
          return once?.(from, to) ?? files.rename(from, to);
        }),
      open: (path, options) =>
        Effect.map(files.open(path, options), (file) =>
          faults.failSync(path)
            ? Object.create(file, { sync: { value: Effect.fail(diskFailure()) } })
            : file,
        ),
    });
  }),
).pipe(Layer.provideMerge(NodeFilesLive));

const open = (directory: string) =>
  openLocalConditionalObjectStore(directory).pipe(Effect.provide(FaultyFilesLive));

const inDirectory = <Value, Error>(
  use: (directory: string) => Effect.Effect<Value, Error, Scope.Scope>,
) => Effect.runPromise(Effect.scoped(Effect.flatMap(temporaryDirectory, use)));

const withLocal = <Value, Error>(
  use: (
    objects: ConditionalObjectStore,
    directory: string,
  ) => Effect.Effect<Value, Error, Scope.Scope>,
) =>
  inDirectory((directory) => Effect.flatMap(open(directory), (objects) => use(objects, directory)));

beforeEach(() => Object.assign(faults, { renames: 0, rename: undefined, failSync: () => false }));

describe("local history writer ownership", () => {
  it("rejects another owner through the real path or a symlink even when the lock is old", () =>
    withLocal((_objects, directory) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          fs.utimes(join(directory, ".conversation-history.lock"), new Date(0), new Date(0)),
        );
        expect(failure(yield* Effect.exit(open(directory)))).toMatchObject({
          _tag: "LocalHistoryWriterBusy",
        });
        const alias = join(directory, "alias");
        yield* Effect.promise(() => fs.symlink(directory, alias, "dir"));
        expect(failure(yield* Effect.exit(open(alias)))).toMatchObject({
          _tag: "LocalHistoryWriterBusy",
        });
      }),
    ));

  it("rejects a symlink in place of the writer lock", () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const target = join(directory, "not-a-lock");
        yield* Effect.promise(() => fs.writeFile(target, "unchanged"));
        yield* Effect.promise(() =>
          fs.symlink(target, join(directory, ".conversation-history.lock")),
        );
        expect(failure(yield* Effect.exit(open(directory)))).toMatchObject({
          _tag: "StorageBackendError",
        });
        expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("unchanged");
      }),
    ));

  it("finishes an in-flight replacement before cancellation can release ownership", () =>
    inDirectory((directory) =>
      Effect.gen(function* () {
        const ownedScope = yield* Effect.acquireRelease(Scope.make(), (scope) =>
          Scope.close(scope, Exit.succeed(undefined)),
        );
        const objects = yield* open(directory).pipe(Effect.provideService(Scope.Scope, ownedScope));
        const lock = join(directory, ".conversation-history.lock");
        const inode = (yield* Effect.promise(() => fs.stat(lock))).ino;
        yield* objects.putIfVersion(key, null, encode("old\n"));
        const old = yield* objects.getVersioned(key);
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        faults.rename = (from, to) =>
          Deferred.succeed(reached, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Effect.promise(() => fs.rename(from, to))),
          );
        const writer = yield* Effect.forkChild(
          objects.putIfVersion(key, old.version, encode("new\n")),
        );
        yield* Deferred.await(reached);
        writer.interruptUnsafe();
        const closing = yield* Effect.forkChild(Scope.close(ownedScope, Exit.succeed(undefined)));
        try {
          expectBytes(
            yield* Effect.promise(() => fs.readFile(join(directory, key))),
            encode("old\n"),
          );
          expect(failure(yield* Effect.exit(open(directory)))).toMatchObject({
            _tag: "LocalHistoryWriterBusy",
          });
        } finally {
          yield* Deferred.succeed(release, undefined);
        }
        yield* Fiber.await(writer);
        yield* Fiber.join(closing);
        yield* expectFailure(objects.getVersioned(key), "StorageBackendError");
        yield* expectFailure(
          objects.putIfVersion(key, old.version, encode("wrong\n")),
          "StorageBackendError",
        );
        const reopened = yield* open(directory);
        expectBytes((yield* reopened.getVersioned(key)).bytes, encode("new\n"));
        expect((yield* Effect.promise(() => fs.stat(lock))).ino).toBe(inode);
      }),
    ));
});

describe("local history file replacement", () => {
  it.each(["first write", "replacement"])(
    "keeps the destination intact if rename fails during %s",
    (phase) =>
      withLocal((objects, directory) =>
        Effect.gen(function* () {
          let version: string | null = null;
          if (phase === "replacement") {
            yield* objects.putIfVersion(key, null, encode("old\n"));
            version = (yield* objects.getVersioned(key)).version;
          }
          faults.rename = () => Effect.fail(diskFailure());
          const exit = yield* Effect.exit(objects.putIfVersion(key, version, encode("new\n")));
          expect(failure(exit)).toMatchObject({ _tag: "StorageBackendError", operation: "write" });
          if (phase === "replacement")
            expectBytes((yield* objects.getVersioned(key)).bytes, encode("old\n"));
          else
            expect(failure(yield* Effect.exit(objects.getVersioned(key)))).toMatchObject({
              _tag: "ObjectMissing",
            });
          const files = yield* Effect.promise(() => fs.readdir(dirname(join(directory, key))));
          expect(files).toEqual(phase === "replacement" ? ["test.jsonl"] : []);
        }),
      ),
  );

  it("retries a failed parent-directory flush even when the directory was already created", () =>
    withLocal((objects, directory) =>
      Effect.gen(function* () {
        let rootFlushes = 0;
        faults.failSync = (path) => path === directory && ++rootFlushes === 1;
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(key, null, encode("new\n")))),
        ).toMatchObject({ _tag: "StorageBackendError" });
        expect(failure(yield* Effect.exit(objects.getVersioned(key)))).toMatchObject({
          _tag: "ObjectMissing",
        });
        yield* objects.putIfVersion(key, null, encode("new\n"));
        expect(rootFlushes).toBe(2);
        expectBytes((yield* objects.getVersioned(key)).bytes, encode("new\n"));
      }),
    ));

  it("does not publish a replacement whose file flush failed", () =>
    withLocal((objects, directory) =>
      Effect.gen(function* () {
        yield* objects.putIfVersion(key, null, encode("old\n"));
        const old = yield* objects.getVersioned(key);
        faults.renames = 0;
        faults.failSync = (path) => path.endsWith(".tmp");
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(key, old.version, encode("new\n")))),
        ).toMatchObject({ _tag: "StorageBackendError" });
        expect(faults.renames).toBe(0);
        expectBytes((yield* objects.getVersioned(key)).bytes, encode("old\n"));
        expect(yield* Effect.promise(() => fs.readdir(join(directory, "sessions")))).toEqual([
          "test.jsonl",
        ]);
      }),
    ));

  it("does not confirm a renamed file until its directory can be flushed", () =>
    withLocal((objects, directory) =>
      Effect.gen(function* () {
        yield* objects.putIfVersion(key, null, encode("old\n"));
        const old = yield* objects.getVersioned(key);
        const parent = dirname(join(directory, key));
        faults.failSync = (path) => path === parent;
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(key, old.version, encode("new\n")))),
        ).toMatchObject({ _tag: "StorageBackendError", operation: "write" });
        expectBytes(
          yield* Effect.promise(() => fs.readFile(join(directory, key))),
          encode("new\n"),
        );
        expect(failure(yield* Effect.exit(objects.getVersioned(key)))).toMatchObject({
          _tag: "StorageBackendError",
          operation: "read",
        });
        faults.failSync = () => false;
        expectBytes((yield* objects.getVersioned(key)).bytes, encode("new\n"));
      }),
    ));

  it.each([
    "../escape.jsonl",
    "/absolute.jsonl",
    "nested/../../escape",
    "",
    "a\\b",
    ".conversation-history.lock",
  ])("rejects unsafe object key %s", (unsafeKey) =>
    withLocal((objects) =>
      Effect.gen(function* () {
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(unsafeKey, null, encode("wrong\n")))),
        ).toMatchObject({ _tag: "StorageBackendError" });
        expect(failure(yield* Effect.exit(objects.getVersioned(unsafeKey)))).toMatchObject({
          _tag: "StorageBackendError",
        });
      }),
    ),
  );

  it("does not follow symlinks in object paths", () =>
    withLocal((objects, directory) =>
      Effect.gen(function* () {
        const outside = yield* temporaryDirectory;
        yield* Effect.promise(() => fs.symlink(outside, join(directory, "sessions"), "dir"));
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(key, null, encode("wrong\n")))),
        ).toMatchObject({ _tag: "StorageBackendError" });
        expect(yield* Effect.promise(() => fs.readdir(outside))).toEqual([]);
        yield* Effect.promise(() => fs.unlink(join(directory, "sessions")));
        yield* Effect.promise(() => fs.mkdir(join(directory, "sessions")));
        const target = join(outside, "target.jsonl");
        yield* Effect.promise(() => fs.writeFile(target, "outside\n"));
        yield* Effect.promise(() => fs.symlink(target, join(directory, key)));
        expect(failure(yield* Effect.exit(objects.getVersioned(key)))).toMatchObject({
          _tag: "StorageBackendError",
        });
        expect(
          failure(yield* Effect.exit(objects.putIfVersion(key, null, encode("wrong\n")))),
        ).toMatchObject({ _tag: "StorageBackendError" });
        expect(yield* Effect.promise(() => fs.readFile(target, "utf8"))).toBe("outside\n");
      }),
    ));
});
