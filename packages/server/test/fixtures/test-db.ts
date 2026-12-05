import {
  AccountDatabase,
  users,
  type DatabaseHandle,
  VaultFiles,
  type VaultDatabase,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { Effect } from "effect";

import type { LanguageModel } from "../../src/platform/llm.ts";
import { makeAskRunner } from "../../src/update/compile-asks.ts";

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

export const onlyVault = <Row>(vaultId: Uuid, rows: Readonly<Record<string, Row[]>>): Row[] =>
  rows[vaultId] ?? [];

export const testAskRunner = (
  languageModel: LanguageModel["Service"],
  scope: { readonly vaultId: Uuid; readonly runId: Uuid },
) =>
  Effect.flatMap(testDb, (db) =>
    makeAskRunner({ account: db.account, db: db.vault(scope.vaultId), languageModel }, scope),
  );
