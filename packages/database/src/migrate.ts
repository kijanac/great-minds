import * as fs from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { migrate } from "drizzle-orm/effect-sqlite-node/migrator";
import { Context, Data, Effect, Layer } from "effect";
import * as Reactivity from "effect/reactivity/Reactivity";
import * as SqlClient from "effect/sql/SqlClient";

import { AccountDatabase, drizzleOn, makeDatabaseHandle } from "./client.ts";
import { makeReaderPool, makeWriter, type ReaderPool } from "./sqlite-client.ts";

const migrationsRoot = fileURLToPath(new URL("../drizzle", import.meta.url));

export type FileKind = "account" | "vault";

const { getExtensionPath } = createRequire(import.meta.url)("@sqliteai/sqlite-vector") as {
  readonly getExtensionPath: () => string;
};

export const vectorInit =
  "select vector_init('search_index', 'embedding', 'type=FLOAT16,dimension=1024,distance=COSINE')";

export type MigrationResult = {
  readonly applied: readonly string[];
};

export class DatabaseFileBusy extends Data.TaggedError("DatabaseFileBusy")<{
  readonly file: string;
}> {
  override readonly message = `another process is serving ${this.file}`;
}

export class ForeignKeyViolations extends Data.TaggedError("ForeignKeyViolations")<{
  readonly rows: readonly unknown[];
}> {
  override readonly message = `migration left ${this.rows.length} foreign key violation(s)`;
}

const heldLocks = new Map<
  string,
  { readonly handle: Promise<fs.promises.FileHandle | undefined>; users: number }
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
    if (tryLock(opened.fd)) return opened;
    await opened.close();
    return undefined;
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
  await (await held.handle)?.close();
};

const lockFile = (file: string) =>
  Effect.acquireRelease(
    Effect.flatMap(
      Effect.promise(() => acquireLock(file)),
      (handle) =>
        handle === undefined
          ? Effect.andThen(
              Effect.promise(() => releaseLock(file)),
              Effect.fail(new DatabaseFileBusy({ file })),
            )
          : Effect.void,
    ),
    () => Effect.promise(() => releaseLock(file)),
  );

const appliedMigrations = (writer: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const journal = yield* writer.unsafe<{ readonly n: number }>(
      "select count(*) as n from sqlite_master where type = 'table' and name = '__drizzle_migrations'",
    );
    if (Number(journal[0]?.n ?? 0) === 0) return [];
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

export const migrateDatabase = (kinds: ReadonlyArray<FileKind>) =>
  Effect.gen(function* () {
    const writer = yield* SqlClient.SqlClient;
    const before = yield* appliedMigrations(writer);
    const drizzle = yield* drizzleOn(writer);
    for (const kind of kinds) {
      yield* withForeignKeysOff(
        writer,
        migrate(drizzle, { migrationsFolder: join(migrationsRoot, kind) }),
      );
    }
    const after = yield* appliedMigrations(writer);
    if (kinds.includes("vault")) {
      yield* writer.unsafe(vectorInit);
      if (before.length === 0)
        yield* writer.unsafe("select vector_quantize('search_index', 'embedding')");
    }
    yield* writer.unsafe("pragma optimize=0x10002");
    return { applied: after.filter((name) => !before.includes(name)) } satisfies MigrationResult;
  }).pipe(Effect.orDie);

export const logMigrationResult = (result: MigrationResult, vaultId?: string) => {
  const file = vaultId === undefined ? { file: "account" } : { file: "vault", vault_id: vaultId };
  console.log(
    JSON.stringify(
      result.applied.length > 0
        ? { event: "database_migrations_applied", ...file, migrations: result.applied }
        : { event: "database_migrations_current", ...file },
    ),
  );
};

export const filePath = (url: string) => url.replace(/^sqlite:/, "");

const readerSetup = [
  "PRAGMA mmap_size = 4294967296",
  vectorInit,
  "select sum(length(data)) from vector0_search_index_embedding",
];

export type OpenedFile = {
  readonly writer: SqlClient.SqlClient;
  readonly readers: ReaderPool;
  readonly migration: MigrationResult;
};

export const openDatabaseFile = (options: {
  readonly file: string;
  readonly kinds: ReadonlyArray<FileKind>;
  readonly readers: number;
  readonly extensions: ReadonlyArray<string>;
  readonly migrate: boolean;
  readonly lock: boolean;
}) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => fs.promises.mkdir(dirname(options.file), { recursive: true }));
    if (options.lock) yield* lockFile(options.file);
    const vault = options.kinds.includes("vault");
    const extensions = vault ? [getExtensionPath(), ...options.extensions] : options.extensions;
    const writer = yield* makeWriter({
      filename: options.file,
      extensions,
      setup: vault && !options.migrate ? [vectorInit] : [],
    });
    const migration = options.migrate
      ? yield* migrateDatabase(options.kinds).pipe(
          Effect.provideService(SqlClient.SqlClient, writer),
        )
      : { applied: [] };
    const readers = yield* makeReaderPool({
      filename: options.file,
      readers: options.readers,
      extensions,
      setup: vault ? readerSetup : [],
    });
    return { writer, readers, migration } satisfies OpenedFile;
  });

export class AccountMigration extends Context.Service<AccountMigration, MigrationResult>()(
  "@great-minds/database/AccountMigration",
) {}

export const layerAccountFile = (options: {
  readonly file: string;
  readonly readers: number;
  readonly migrate: boolean;
}) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const opened = yield* openDatabaseFile({
        file: options.file,
        kinds: ["account"],
        readers: options.readers,
        extensions: [],
        migrate: options.migrate,
        lock: options.migrate,
      });
      const handle = yield* makeDatabaseHandle(opened.writer, opened.readers);
      return Context.make(SqlClient.SqlClient, opened.writer).pipe(
        Context.add(AccountDatabase, handle),
        Context.add(AccountMigration, opened.migration),
      );
    }),
  ).pipe(Layer.provide(Reactivity.layer));
