import { type TransactionClient, vaultMemberships, vaults } from "@great-minds/database";
import { newUuid, type Uuid } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";

type StoredRole = typeof vaultMemberships.$inferSelect.role;

export const addMember = (tx: TransactionClient, userId: Uuid, role: StoredRole) =>
  tx
    .insert(vaultMemberships)
    .values({ id: newUuid(), userId, role })
    .onConflictDoNothing({ target: vaultMemberships.userId });

export const setMemberRole = (tx: TransactionClient, userId: Uuid, role: StoredRole) =>
  tx
    .update(vaultMemberships)
    .set({ role })
    .where(eq(vaultMemberships.userId, userId))
    .returning({ role: vaultMemberships.role });

export const removeMember = (tx: TransactionClient, userId: Uuid) =>
  tx
    .delete(vaultMemberships)
    .where(eq(vaultMemberships.userId, userId))
    .returning({ id: vaultMemberships.id });

export const openVault = (
  tx: TransactionClient,
  input: { readonly vaultId: Uuid; readonly name: string; readonly ownerId: Uuid },
) =>
  Effect.gen(function* () {
    const [row] = yield* tx
      .insert(vaults)
      .values({ id: input.vaultId, name: input.name, ownerId: input.ownerId })
      .returning();
    yield* addMember(tx, input.ownerId, "EDITOR");
    return row ?? (yield* Effect.die(new Error("vault insert returned no row")));
  });

export const setVaultName = (tx: TransactionClient, vaultId: Uuid, name: string) =>
  tx.update(vaults).set({ name }).where(eq(vaults.id, vaultId));

export const markVaultDeleted = (tx: TransactionClient, vaultId: Uuid) =>
  tx
    .update(vaults)
    .set({ deletedAt: sql`coalesce(${vaults.deletedAt}, now())` })
    .where(eq(vaults.id, vaultId));

export const transferVault = (tx: TransactionClient, vaultId: Uuid, from: Uuid, to: Uuid) =>
  Effect.gen(function* () {
    yield* tx.update(vaults).set({ ownerId: to }).where(eq(vaults.id, vaultId));
    yield* tx
      .update(vaultMemberships)
      .set({ role: "EDITOR" })
      .where(eq(vaultMemberships.userId, from));
  });
