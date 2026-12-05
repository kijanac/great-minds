import { type AccountDatabase, type VaultFiles } from "@great-minds/database";
import { Effect, Redacted, type Scope } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

import { databaseFiles } from "../../src/platform/db.ts";

const databaseUrl = process.env.REPLY_HISTORY_TEST_DATABASE_URL;
if (
  databaseUrl === undefined ||
  !/^sqlite:.*\/great-minds-test-[^/]+\/worker-\d+\/account\.sqlite$/.test(databaseUrl) ||
  process.env.USEARCH_SQLITE_EXT === undefined
) {
  throw new Error("Run pnpm test:history-settlement to use dedicated disposable database files");
}
export const replyHistoryTestDatabaseUrl = databaseUrl;

export const TestDatabaseLive = databaseFiles(Redacted.make(databaseUrl), {
  migrate: false,
  readers: 2,
});

export const runHistoryDatabase = <Value, Error>(
  use: Effect.Effect<
    Value,
    Error,
    Scope.Scope | AccountDatabase | VaultFiles | SqlClient.SqlClient
  >,
) => Effect.runPromise(Effect.scoped(use).pipe(Effect.provide(TestDatabaseLive)));

export const resetWorkflowQueue = () =>
  runHistoryDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const table of ["cluster_messages", "cluster_replies", "cluster_migrations"]) {
        yield* sql.unsafe(`drop table if exists ${table}`);
      }
    }).pipe(Effect.orDie),
  );
