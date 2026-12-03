import {
  AccountDatabase,
  users,
  type DatabaseHandle,
  VaultFiles,
  type VaultDatabase,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

export type TestDb = {
  readonly account: DatabaseHandle;
  readonly vault: (vaultId: Uuid) => VaultDatabase;
  readonly reset: Effect.Effect<void>;
};

export const testDb = Effect.gen(function* () {
  const account = yield* AccountDatabase;
  const files = yield* VaultFiles;
  const open = (vaultId: Uuid) => files.create(vaultId);
  return {
    account,
    vault: (vaultId) => ({
      vaultId,
      query: (f) => Effect.flatMap(open(vaultId), (db) => db.query(f)),
      write: (f) => Effect.flatMap(open(vaultId), (db) => db.write(f)),
      transaction: (f) => Effect.flatMap(open(vaultId), (db) => db.transaction(f)),
      quantizeSearchIndex: Effect.flatMap(open(vaultId), (db) => db.quantizeSearchIndex),
    }),
    reset: Effect.gen(function* () {
      for (const db of yield* files.all) yield* files.remove(db.vaultId);
      yield* account.write((d) => d.delete(users));
    }),
  } satisfies TestDb;
});

export const onlyVault = <Row extends { readonly id?: unknown; readonly vaultId?: unknown }>(
  vaultId: Uuid,
  rows: readonly Row[],
) => rows.filter((row) => (row.vaultId ?? row.id) === vaultId);
