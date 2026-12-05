import { Uuid } from "@great-minds/domain";
import {
  Context,
  Data,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Scope,
  SynchronizedRef,
} from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";

import { makeVaultDatabase, type VaultDatabase } from "./client.ts";
import { type MigrationResult, openDatabaseFile } from "./migrate.ts";

export class VaultFileMissing extends Data.TaggedError("VaultFileMissing")<{
  readonly vaultId: Uuid;
}> {
  override readonly message = `this server holds no file for vault ${this.vaultId}`;
}

type Opened = { readonly database: VaultDatabase; readonly scope: Scope.Closeable };

type VaultFilesShape = {
  readonly get: (vaultId: Uuid) => Effect.Effect<VaultDatabase>;
  readonly vault: (vaultId: Uuid) => VaultDatabase;
  readonly find: (vaultId: Uuid) => Effect.Effect<Option.Option<VaultDatabase>>;
  readonly all: Effect.Effect<ReadonlyArray<VaultDatabase>>;
  readonly create: (vaultId: Uuid) => Effect.Effect<VaultDatabase>;
  readonly remove: (vaultId: Uuid) => Effect.Effect<void>;
  readonly migrations: Effect.Effect<ReadonlyArray<readonly [Uuid, MigrationResult]>>;
};

export type VaultHandles = (vaultId: Uuid) => VaultDatabase;

export class VaultFiles extends Context.Service<VaultFiles, VaultFilesShape>()(
  "@great-minds/database/VaultFiles",
) {}

const decodeVaultId = Schema.decodeUnknownOption(Uuid);

export const layerVaultFiles = (options: {
  readonly directory: string;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
  readonly migrate: boolean;
}) =>
  Layer.effect(
    VaultFiles,
    Effect.gen(function* () {
      const outer = yield* Scope.Scope;
      const reactivity = yield* Reactivity.Reactivity;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const vaultFileName = (vaultId: Uuid) => path.join(options.directory, `${vaultId}.sqlite`);
      yield* fs.makeDirectory(options.directory, { recursive: true }).pipe(Effect.orDie);

      const openOne = (vaultId: Uuid, migrate: boolean) =>
        Effect.gen(function* () {
          const scope = yield* Scope.fork(outer, "sequential");
          const opened = yield* openDatabaseFile({
            file: vaultFileName(vaultId),
            kinds: ["vault"],
            readers: options.readers,
            extensions: options.extensions,
            migrate,
            lock: options.migrate,
          }).pipe(
            Scope.provide(scope),
            Effect.provideService(Reactivity.Reactivity, reactivity),
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          const database = yield* makeVaultDatabase(vaultId, opened.writer, opened.readers);
          return { opened: { database, scope } satisfies Opened, migration: opened.migration };
        }).pipe(Effect.orDie);

      const listed = Effect.map(fs.readDirectory(options.directory).pipe(Effect.orDie), (names) =>
        names.toSorted().flatMap((name) => {
          const match = /^(.+)\.sqlite$/.exec(name);
          return match === null ? [] : Option.toArray(decodeVaultId(match[1]));
        }),
      );

      const initial = new Map<Uuid, Opened>();
      const migrations: Array<readonly [Uuid, MigrationResult]> = [];
      for (const vaultId of yield* listed) {
        const { opened, migration } = yield* openOne(vaultId, options.migrate);
        initial.set(vaultId, opened);
        migrations.push([vaultId, migration]);
      }
      const files = yield* SynchronizedRef.make(initial);

      const present = (vaultId: Uuid) => fs.exists(vaultFileName(vaultId)).pipe(Effect.orDie);

      const refresh = SynchronizedRef.modifyEffect(files, (map) =>
        Effect.gen(function* () {
          const onDisk = yield* listed;
          const gone = [...map].filter(([vaultId]) => !onDisk.includes(vaultId));
          const unknown = onDisk.filter((vaultId) => !map.has(vaultId));
          if (gone.length === 0 && unknown.length === 0) return [map, map] as const;
          const next = new Map(map);
          for (const [vaultId, file] of gone) {
            yield* Scope.close(file.scope, Exit.void);
            next.delete(vaultId);
          }
          for (const vaultId of unknown)
            next.set(vaultId, (yield* openOne(vaultId, options.migrate)).opened);
          return [next, next] as const;
        }),
      );

      const find = (vaultId: Uuid) =>
        Effect.gen(function* () {
          const map = yield* SynchronizedRef.get(files);
          const current = map.has(vaultId) && (yield* present(vaultId)) ? map : yield* refresh;
          return Option.map(Option.fromNullishOr(current.get(vaultId)), (entry) => entry.database);
        });

      const get = (vaultId: Uuid) =>
        Effect.flatMap(find(vaultId), (found) =>
          Option.match(found, {
            onNone: () => Effect.die(new VaultFileMissing({ vaultId })),
            onSome: Effect.succeed,
          }),
        );

      return {
        find,
        get,
        vault: (vaultId) => ({
          vaultId,
          query: (f) => Effect.flatMap(get(vaultId), (db) => db.query(f)),
          write: (f) => Effect.flatMap(get(vaultId), (db) => db.write(f)),
          transaction: (f) => Effect.flatMap(get(vaultId), (db) => db.transaction(f)),
          quantizeSearchIndex: Effect.flatMap(get(vaultId), (db) => db.quantizeSearchIndex),
        }),
        all: Effect.map(refresh, (map) => [...map.values()].map((entry) => entry.database)),
        create: (vaultId) =>
          SynchronizedRef.modifyEffect(files, (map) =>
            Effect.gen(function* () {
              const existing = map.get(vaultId);
              if (existing !== undefined && (yield* present(vaultId)))
                return [existing.database, map] as const;
              if (existing !== undefined) yield* Scope.close(existing.scope, Exit.void);
              const { opened } = yield* openOne(vaultId, true);
              const next = new Map(map);
              next.set(vaultId, opened);
              return [opened.database, next] as const;
            }),
          ),
        remove: (vaultId) =>
          SynchronizedRef.updateEffect(files, (map) =>
            Effect.gen(function* () {
              const existing = map.get(vaultId);
              if (existing !== undefined) yield* Scope.close(existing.scope, Exit.void);
              const file = vaultFileName(vaultId);
              yield* Effect.forEach(
                [file, `${file}-wal`, `${file}-shm`, `${file}.lock`],
                (sibling) => fs.remove(sibling, { force: true }),
                { concurrency: "unbounded", discard: true },
              ).pipe(Effect.orDie);
              const next = new Map(map);
              next.delete(vaultId);
              return next;
            }),
          ),
        migrations: Effect.succeed(migrations),
      } satisfies VaultFilesShape;
    }),
  ).pipe(Layer.provide(Reactivity.layer));
