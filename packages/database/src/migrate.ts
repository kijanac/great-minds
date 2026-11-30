import * as fs from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/effect-sqlite-node/migrator";
import { Context, Data, Effect, Layer } from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as SqlClient from "effect/sql/SqlClient";

import { drizzleOn } from "./client.ts";
import { makeReaderPool, makeWriter, VaultReader } from "./sqlite-client.ts";

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

const { getExtensionPath } = createRequire(import.meta.url)("@sqliteai/sqlite-vector") as {
  readonly getExtensionPath: () => string;
};

export const vectorInit =
  "select vector_init('search_index', 'embedding', 'type=FLOAT16,dimension=1024,distance=COSINE')";

export type MigrationResult = {
  readonly applied: readonly string[];
};

export class VaultFileBusy extends Data.TaggedError("VaultFileBusy")<{ readonly file: string }> {
  override get message() {
    return `another process is serving ${this.file}`;
  }
}

export class ForeignKeyViolations extends Data.TaggedError("ForeignKeyViolations")<{
  readonly rows: readonly unknown[];
}> {
  override get message() {
    return `migration left ${this.rows.length} foreign key violation(s)`;
  }
}

const heldLocks = new Map<
  string,
  { readonly handle: Promise<fs.promises.FileHandle>; users: number }
>();

const acquireLock = (file: string) => {
  const held = heldLocks.get(file);
  if (held !== undefined) {
    held.users += 1;
    return held.handle;
  }
  const handle = (async () => {
    const { tryLock } = await import("fs-native-extensions");
    const opened = await fs.promises.open(
      `${file}.lock`,
      fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW,
      0o600,
    );
    if (!tryLock(opened.fd)) {
      await opened.close();
      throw new VaultFileBusy({ file });
    }
    return opened;
  })();
  heldLocks.set(file, { handle, users: 1 });
  handle.catch(() => heldLocks.delete(file));
  return handle;
};

const releaseLock = async (file: string) => {
  const held = heldLocks.get(file);
  if (held === undefined) return;
  held.users -= 1;
  if (held.users > 0) return;
  heldLocks.delete(file);
  await (await held.handle).close();
};

const lockVaultFile = (file: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => acquireLock(file),
      catch: (error) => (error instanceof VaultFileBusy ? error : new Error(String(error))),
    }),
    () => Effect.promise(() => releaseLock(file)),
  );

const appliedMigrations = (writer: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const journal = yield* writer.unsafe<{ readonly n: number }>(
      "select count(*) as n from sqlite_master where type = 'table' and name = '__drizzle_migrations'",
    );
    if (Number(journal[0]?.n ?? 0) === 0) return [] as string[];
    const rows = yield* writer.unsafe<{ readonly name: string }>(
      "select name from __drizzle_migrations order by id",
    );
    return rows.map((row) => row.name);
  });

const withForeignKeysOff = <A, E, R>(writer: SqlClient.SqlClient, run: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    writer.unsafe("pragma foreign_keys = off"),
    () =>
      writer.withTransaction(
        Effect.gen(function* () {
          const result = yield* run;
          const violations = yield* writer.unsafe("pragma foreign_key_check");
          if (violations.length > 0) return yield* new ForeignKeyViolations({ rows: violations });
          return result;
        }),
      ),
    () => Effect.orDie(writer.unsafe("pragma foreign_keys = on")),
  );

export const migrateDatabase = Effect.gen(function* () {
  const writer = yield* SqlClient.SqlClient;
  const before = yield* appliedMigrations(writer);
  const drizzle = yield* drizzleOn(writer);
  yield* withForeignKeysOff(writer, migrate(drizzle, { migrationsFolder }));
  const after = yield* appliedMigrations(writer);
  yield* writer.unsafe(vectorInit);
  if (before.length === 0)
    yield* writer.unsafe("select vector_quantize('search_index', 'embedding')");
  return { applied: after.filter((name) => !before.includes(name)) } satisfies MigrationResult;
}).pipe(Effect.orDie);

export const logMigrationResult = (result: MigrationResult) => {
  console.log(
    JSON.stringify(
      result.applied.length > 0
        ? { event: "database_migrations_applied", migrations: result.applied }
        : { event: "database_migrations_current" },
    ),
  );
};

export class VaultMigration extends Context.Service<VaultMigration, MigrationResult>()(
  "@great-minds/database/VaultMigration",
) {}

export const vaultFilePath = (url: string) => url.replace(/^sqlite:/, "");

const readerSetup = [
  "PRAGMA mmap_size = 4294967296",
  vectorInit,
  "select sum(length(data)) from vector0_search_index_embedding",
];

export const layerVaultConnection = (options: {
  readonly file: string;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
}) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const extensions = [getExtensionPath(), ...options.extensions];
      const writer = yield* makeWriter({
        filename: options.file,
        extensions,
        setup: [vectorInit],
      });
      const readers = yield* makeReaderPool({
        filename: options.file,
        readers: options.readers,
        extensions,
        setup: readerSetup,
      });
      return Context.make(SqlClient.SqlClient, writer).pipe(Context.add(VaultReader, readers));
    }),
  ).pipe(Layer.provide(Reactivity.layer));

export const layerVaultFile = (options: {
  readonly file: string;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
}) =>
  Layer.effectContext(
    Effect.gen(function* () {
      yield* lockVaultFile(options.file);
      const extensions = [getExtensionPath(), ...options.extensions];
      const writer = yield* makeWriter({ filename: options.file, extensions });
      const migration = yield* migrateDatabase.pipe(
        Effect.provideService(SqlClient.SqlClient, writer),
      );
      const readers = yield* makeReaderPool({
        filename: options.file,
        readers: options.readers,
        extensions,
        setup: readerSetup,
      });
      return Context.make(SqlClient.SqlClient, writer).pipe(
        Context.add(VaultReader, readers),
        Context.add(VaultMigration, migration),
      );
    }),
  ).pipe(Layer.provide(Reactivity.layer));
