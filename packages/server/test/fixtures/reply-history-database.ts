import { Database, DatabaseLive, layerVaultConnection, vaultFilePath } from "@great-minds/database";
import { Effect, Layer, type Scope } from "effect";
import * as SqlClient from "effect/sql/SqlClient";

const databaseUrl = process.env.REPLY_HISTORY_TEST_DATABASE_URL;
const usearch = process.env.USEARCH_SQLITE_EXT;
if (
  databaseUrl === undefined ||
  !/^sqlite:.*\/great-minds-test-[^/]+\/worker-\d+\.sqlite$/.test(databaseUrl) ||
  usearch === undefined
) {
  throw new Error("Run pnpm test:history-settlement to use a dedicated disposable vault file");
}
export const replyHistoryTestDatabaseUrl = databaseUrl;

export const TestSqliteLive = layerVaultConnection({
  file: vaultFilePath(databaseUrl),
  readers: 2,
  extensions: [usearch],
});

const TestDatabase = DatabaseLive.pipe(Layer.provideMerge(TestSqliteLive));

export const runHistoryDatabase = <Value, Error>(
  use: Effect.Effect<Value, Error, Scope.Scope | Database | SqlClient.SqlClient>,
) => Effect.runPromise(Effect.scoped(use).pipe(Effect.provide(TestDatabase)));

export const resetWorkflowQueue = () =>
  runHistoryDatabase(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const table of ["cluster_messages", "cluster_replies", "cluster_migrations"]) {
        yield* sql.unsafe(`drop table if exists ${table}`);
      }
    }).pipe(Effect.orDie),
  );
