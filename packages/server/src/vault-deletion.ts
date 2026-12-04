import {
  AccountDatabase,
  fileIngestBatches,
  pipelineRuns,
  replies,
  sessions,
  shares,
  sourceProposals,
  type TransactionClient,
  urlIngestRequests,
  users,
  type VaultDatabase,
  VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import { type Forbidden, NotFound, Uuid } from "@great-minds/domain";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { Cause, Context, Effect, Layer, Option, Schema } from "effect";

import { backgroundLoop } from "./background-loop.ts";
import { StructuredLogger } from "./logging.ts";
import { isActiveRun } from "./pipeline-runs.ts";
import { ContentStorage, StagedStorage, userOwner, vaultOwner } from "./storage.ts";
import { ownerOnly, vaultRow } from "./vault-access.ts";

type VaultDeletionShape = {
  readonly deleteVault: (userId: Uuid, vaultId: Uuid) => Effect.Effect<void, Forbidden | NotFound>;
  readonly deleteAccount: (userId: Uuid) => Effect.Effect<void, NotFound>;
  readonly reconcileOnce: () => Effect.Effect<number>;
};

export class VaultDeletion extends Context.Service<VaultDeletion, VaultDeletionShape>()(
  "@great-minds/server/VaultDeletion",
) {}

const uuidOf = Schema.decodeSync(Uuid);

export const VaultDeletionLive = Layer.effect(
  VaultDeletion,
  Effect.gen(function* () {
    const account = yield* AccountDatabase;
    const vaultFiles = yield* VaultFiles;
    const storage = yield* ContentStorage;
    const stagedStorage = yield* StagedStorage;
    const logger = yield* StructuredLogger;

    const stopLiveReplies = (vaultIds: readonly Uuid[]) =>
      vaultIds.length === 0
        ? Effect.void
        : account.write((d) =>
            d
              .update(replies)
              .set({ stopRequested: true, updatedAt: sql`now()` })
              .where(
                and(
                  inArray(replies.vaultId, [...vaultIds]),
                  inArray(replies.status, ["admitting", "running"]),
                ),
              ),
          );

    const markDeleted = (tx: TransactionClient, vaultId: Uuid) =>
      Effect.gen(function* () {
        yield* tx
          .update(vaults)
          .set({ deletedAt: sql`coalesce(${vaults.deletedAt}, now())` })
          .where(eq(vaults.id, vaultId));
        yield* tx
          .update(pipelineRuns)
          .set({
            status: "cancelled",
            phaseStatus: "failed",
            error: "Vault deleted",
            completedAt: sql`now()`,
            updatedAt: sql`now()`,
          })
          .where(and(eq(pipelineRuns.vaultId, vaultId), isActiveRun));
      });

    // Session shares reference sessions polymorphically (subject_kind/subject_id),
    // so no cascade reaches them; reference shares are user-scoped and survive
    // vault deletion. Conversations themselves belong to the account.
    const deleteSessionShares = (vaultId: Uuid) =>
      account.transaction((tx) =>
        Effect.gen(function* () {
          const sessionRows = yield* tx
            .select({ id: sessions.id })
            .from(sessions)
            .where(eq(sessions.vaultId, vaultId));
          if (sessionRows.length === 0) return;
          yield* tx.delete(shares).where(
            and(
              eq(shares.subjectKind, "session"),
              inArray(
                shares.subjectId,
                sessionRows.map((row) => uuidOf(row.id)),
              ),
            ),
          );
        }),
      );

    const purgeVault = (vaultId: Uuid) =>
      Effect.gen(function* () {
        yield* storage.clear(vaultOwner(vaultId));
        yield* stagedStorage.clearStagedVault(vaultId);
        yield* deleteSessionShares(vaultId);
        yield* vaultFiles.remove(vaultId);
      });

    const ownedVaults = (userId: Uuid) =>
      Effect.flatMap(vaultFiles.all, (files) =>
        Effect.map(
          Effect.forEach(files, (db) =>
            Effect.map(vaultRow(db), (row) => (row?.ownerId === userId ? [db] : [])),
          ),
          (perFile) => perFile.flat(),
        ),
      );

    const retireOwnedVaults = (userId: Uuid) =>
      Effect.gen(function* () {
        const owned = yield* ownedVaults(userId);
        yield* Effect.forEach(owned, (db) => db.transaction((tx) => markDeleted(tx, db.vaultId)), {
          discard: true,
        });
        yield* stopLiveReplies(owned.map((db) => db.vaultId));
        return owned;
      });

    const removeFromVault = (db: VaultDatabase, userId: Uuid) =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.delete(sourceProposals).where(eq(sourceProposals.userId, userId));
          yield* tx.delete(urlIngestRequests).where(eq(urlIngestRequests.createdBy, userId));
          yield* tx.delete(fileIngestBatches).where(eq(fileIngestBatches.createdBy, userId));
          yield* tx.delete(vaultMemberships).where(eq(vaultMemberships.userId, userId));
        }),
      );

    const purgeAccount = (userId: Uuid, owned: readonly VaultDatabase[]) =>
      Effect.gen(function* () {
        yield* Effect.forEach(owned, (db) => purgeVault(db.vaultId), { discard: true });
        yield* Effect.forEach(yield* vaultFiles.all, (db) => removeFromVault(db, userId), {
          discard: true,
        });
        yield* storage.clear(userOwner(userId));
        if ((yield* ownedVaults(userId)).length > 0) return;
        yield* account.write((d) =>
          d.delete(users).where(and(eq(users.id, userId), isNotNull(users.deletedAt))),
        );
      });

    const deferCleanup =
      (event: string, fields: Record<string, string>) => (cause: Cause.Cause<unknown>) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : logger.warn(event, { ...fields, error_message: Cause.pretty(cause) });

    return {
      deleteVault: (userId, vaultId) =>
        Effect.gen(function* () {
          const found = yield* vaultFiles.find(vaultId);
          if (Option.isNone(found)) return yield* new NotFound({ detail: "Vault not found" });
          yield* found.value.transaction((tx) =>
            Effect.gen(function* () {
              const [vault] = yield* tx
                .select({ ownerId: vaults.ownerId })
                .from(vaults)
                .where(eq(vaults.id, vaultId));
              if (vault === undefined) return yield* new NotFound({ detail: "Vault not found" });
              if (vault.ownerId !== userId) return yield* ownerOnly();
              yield* markDeleted(tx, vaultId);
            }),
          );
          yield* stopLiveReplies([vaultId]);
          yield* purgeVault(vaultId).pipe(
            Effect.catchCause(
              deferCleanup("vault_deletion.cleanup_deferred", { vault_id: vaultId }),
            ),
          );
        }),
      deleteAccount: (userId) =>
        Effect.gen(function* () {
          const marked = yield* account.write((d) =>
            d
              .update(users)
              .set({ deletedAt: sql`coalesce(${users.deletedAt}, now())` })
              .where(eq(users.id, userId))
              .returning({ id: users.id }),
          );
          if (marked[0] === undefined) {
            return yield* new NotFound({ detail: "User not found" });
          }
          const owned = yield* retireOwnedVaults(userId);
          yield* purgeAccount(userId, owned).pipe(
            Effect.catchCause(
              deferCleanup("account_deletion.cleanup_deferred", { user_id: userId }),
            ),
          );
        }),
      reconcileOnce: () =>
        Effect.gen(function* () {
          const deletedVaults: Uuid[] = [];
          for (const db of yield* vaultFiles.all) {
            const row = yield* vaultRow(db);
            if (row?.deletedAt !== null && row?.deletedAt !== undefined)
              deletedVaults.push(db.vaultId);
          }
          yield* Effect.forEach(
            deletedVaults,
            (vaultId) =>
              Effect.andThen(stopLiveReplies([vaultId]), purgeVault(vaultId)).pipe(
                Effect.catchCause(
                  deferCleanup("vault_deletion.reconciliation_deferred", { vault_id: vaultId }),
                ),
              ),
            { discard: true },
          );
          const deletedUsers = yield* account.query((d) =>
            d
              .select({ id: users.id })
              .from(users)
              .where(isNotNull(users.deletedAt))
              .orderBy(asc(users.deletedAt))
              .limit(100),
          );
          yield* Effect.forEach(
            deletedUsers,
            (user) =>
              Effect.flatMap(retireOwnedVaults(user.id), (owned) =>
                purgeAccount(user.id, owned),
              ).pipe(
                Effect.catchCause(
                  deferCleanup("account_deletion.reconciliation_deferred", { user_id: user.id }),
                ),
              ),
            { discard: true },
          );
          return deletedVaults.length + deletedUsers.length;
        }),
    } satisfies VaultDeletionShape;
  }),
);

export const DeletionReconcilerLoopLive = Layer.effectDiscard(
  Effect.flatMap(VaultDeletion, (service) =>
    backgroundLoop({
      failureEvent: "deletion.reconciler_tick_failed",
      interval: "1 minute",
      tick: service.reconcileOnce(),
    }),
  ),
);
