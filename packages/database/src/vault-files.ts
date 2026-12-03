import * as fs from "node:fs";
import { join } from "node:path";

import { Uuid } from "@great-minds/domain";
import { Context, Data, Effect, Exit, Layer, Option, Schema, Scope, SynchronizedRef } from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";

import { makeVaultDatabase, type VaultDatabase } from "./client.ts";
import { type MigrationResult, openDatabaseFile } from "./migrate.ts";

export class VaultFileMissing extends Data.TaggedError("VaultFileMissing")<{
  readonly vaultId: Uuid;
}> {
  override get message() {
    return `this server holds no file for vault ${this.vaultId}`;
  }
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

export const vaultFileName = (directory: string, vaultId: Uuid) =>
  join(directory, `${vaultId}.sqlite`);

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
      yield* Effect.promise(() => fs.promises.mkdir(options.directory, { recursive: true }));

      const openOne = (vaultId: Uuid) =>
        Effect.gen(function* () {
          const scope = yield* Scope.fork(outer, "sequential");
          const opened = yield* openDatabaseFile({
            file: vaultFileName(options.directory, vaultId),
            kinds: ["vault"],
            readers: options.readers,
            extensions: options.extensions,
            migrate: options.migrate,
          }).pipe(
            Scope.provide(scope),
            Effect.provideService(Reactivity.Reactivity, reactivity),
            Effect.onError(() => Scope.close(scope, Exit.void)),
          );
          const database = yield* makeVaultDatabase(vaultId, opened.writer, opened.readers);
          return { opened: { database, scope } satisfies Opened, migration: opened.migration };
        }).pipe(Effect.orDie);

      const names = yield* Effect.promise(() => fs.promises.readdir(options.directory));
      const initial = new Map<Uuid, Opened>();
      const migrations: Array<readonly [Uuid, MigrationResult]> = [];
      for (const name of names.toSorted()) {
        const match = /^(.+)\.sqlite$/.exec(name);
        if (match === null) continue;
        const vaultId = decodeVaultId(match[1]);
        if (Option.isNone(vaultId)) continue;
        const { opened, migration } = yield* openOne(vaultId.value);
        initial.set(vaultId.value, opened);
        migrations.push([vaultId.value, migration]);
      }
      const files = yield* SynchronizedRef.make(initial);

      const find = (vaultId: Uuid) =>
        Effect.map(SynchronizedRef.get(files), (map) =>
          Option.map(Option.fromNullishOr(map.get(vaultId)), (entry) => entry.database),
        );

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
        all: Effect.map(SynchronizedRef.get(files), (map) =>
          [...map.values()].map((entry) => entry.database),
        ),
        create: (vaultId) =>
          SynchronizedRef.modifyEffect(files, (map) => {
            const existing = map.get(vaultId);
            if (existing !== undefined) return Effect.succeed([existing.database, map] as const);
            return Effect.map(openOne(vaultId), ({ opened }) => {
              const next = new Map(map);
              next.set(vaultId, opened);
              return [opened.database, next] as const;
            });
          }),
        remove: (vaultId) =>
          SynchronizedRef.updateEffect(files, (map) =>
            Effect.gen(function* () {
              const existing = map.get(vaultId);
              if (existing !== undefined) yield* Scope.close(existing.scope, Exit.void);
              const file = vaultFileName(options.directory, vaultId);
              yield* Effect.promise(() =>
                Promise.all(
                  [file, `${file}-wal`, `${file}-shm`, `${file}.lock`].map((path) =>
                    fs.promises.rm(path, { force: true }),
                  ),
                ),
              );
              const next = new Map(map);
              next.delete(vaultId);
              return next;
            }),
          ),
        migrations: Effect.succeed(migrations),
      } satisfies VaultFilesShape;
    }),
  ).pipe(Layer.provide(Reactivity.layer));
