import { randomUUID } from "node:crypto";
import {
  pipelineRuns,
  sourceProposals,
  urlIngestRequests,
  users,
  vaultMemberships,
  vaults,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq } from "drizzle-orm";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";
import { VaultDeletion } from "../src/deletion.ts";
import {
  initialTime,
  currentState,
  runDb,
  api,
  uuid,
  latestCode,
  firstRow,
  signIn,
  userByEmail,
  ownedVaultsEffect,
  ownedVaults,
  useAuth,
} from "./fixtures/auth.ts";

describe("account deletion", () => {
  useAuth();

  it("refuses sign-in and existing credentials while an account deletion is pending", async () => {
    const pair = await signIn("leaving@example.com");
    const user = await userByEmail("leaving@example.com");
    await runDb(
      Effect.flatMap(testDb, (db) =>
        db.account.write((d) =>
          d.update(users).set({ deletedAt: initialTime }).where(eq(users.id, user.id)),
        ),
      ),
    );

    const existing = await api("GET", "/auth/api-keys", undefined, pair);
    expect(existing.status).toBe(401);

    currentState().clock.set(new Date(initialTime.getTime() + 61 * 1000));
    await api("POST", "/auth/request-code", { email: "leaving@example.com" });
    const signInAgain = await api("POST", "/auth/verify-code", {
      email: "leaving@example.com",
      code: latestCode(),
    });
    expect(signInAgain.status).toBe(401);
    expect(signInAgain.body).toMatchObject({ detail: "This account is being deleted" });
  });

  it("deletes the caller account, owned vault rows, and only that user's memberships", async () => {
    const ownerPair = await signIn("delete-me@example.com");
    await signIn("survivor@example.com");

    const deleteUser = await userByEmail("delete-me@example.com");
    const survivor = await userByEmail("survivor@example.com");
    const deleteUserVault = firstRow(await ownedVaults(deleteUser.id), "owned vault");
    const survivorVault = firstRow(await ownedVaults(survivor.id), "survivor vault");

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(survivorVault.id)
          .write((d) =>
            d.insert(vaultMemberships).values({
              id: uuid(randomUUID()),
              userId: deleteUser.id,
              role: "VIEWER",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    const invalidConfirm = await api("DELETE", "/auth/me", { confirm: "delete" }, ownerPair);
    expect(invalidConfirm.status).toBe(422);
    expect(invalidConfirm.body).toMatchObject({ detail: "Invalid request body" });

    const deleted = await api("DELETE", "/auth/me", { confirm: "DELETE" }, ownerPair);
    expect(deleted.status).toBe(204);

    const remaining = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const deletedUsers = yield* db.account
          .query((d) => d.select().from(users).where(eq(users.id, deleteUser.id)))
          .pipe(Effect.orDie);
        const deletedVaults = yield* db
          .vault(deleteUserVault.id)
          .query((d) => d.select().from(vaults).where(eq(vaults.id, deleteUserVault.id)))
          .pipe(Effect.orDie);
        const survivorVaults = yield* db
          .vault(survivorVault.id)
          .query((d) => d.select().from(vaults).where(eq(vaults.id, survivorVault.id)))
          .pipe(Effect.orDie);
        const deletedMemberships = yield* db
          .vault(survivorVault.id)
          .query((d) =>
            d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, deleteUser.id)),
          )
          .pipe(Effect.orDie);
        return {
          deletedUsers,
          deletedVaults,
          survivorVaults,
          deletedMemberships,
        };
      }),
    );

    expect(remaining.deletedUsers).toHaveLength(0);
    expect(remaining.deletedVaults).toHaveLength(0);
    expect(remaining.survivorVaults).toHaveLength(1);
    expect(remaining.deletedMemberships).toHaveLength(0);
  });

  it("removes a deleted account's proposals and URL requests from other people's vault files", async () => {
    const ownerPair = await signIn("leaving@example.com");
    await signIn("staying@example.com");
    const leaving = await userByEmail("leaving@example.com");
    const staying = await userByEmail("staying@example.com");
    const stayingVault = firstRow(await ownedVaults(staying.id), "staying vault");
    const runId = uuid(randomUUID());

    await runDb(
      Effect.gen(function* () {
        const db = (yield* testDb).vault(stayingVault.id);
        yield* db.transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.insert(vaultMemberships).values({
              id: uuid(randomUUID()),
              userId: leaving.id,
              role: "EDITOR",
            });
            yield* tx.insert(sourceProposals).values({
              id: uuid(randomUUID()),
              userId: leaving.id,
              status: "PENDING",
              contentType: "user_suggestion",
              destPath: "raw/docs/suggested.md",
              sourceId: uuid(randomUUID()),
            });
            yield* tx.insert(pipelineRuns).values({
              id: runId,
              trigger: "url",
              status: "pending",
              currentPhase: "",
            });
            yield* tx.insert(urlIngestRequests).values({
              id: runId,
              createdBy: leaving.id,
              canonicalUrl: "https://example.com/article",
            });
          }),
        );
      }).pipe(Effect.orDie),
    );

    expect((await api("DELETE", "/auth/me", { confirm: "DELETE" }, ownerPair)).status).toBe(204);

    const left = await runDb(
      Effect.gen(function* () {
        const db = (yield* testDb).vault(stayingVault.id);
        return {
          memberships: yield* db.query((d) =>
            d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, leaving.id)),
          ),
          proposals: yield* db.query((d) =>
            d.select().from(sourceProposals).where(eq(sourceProposals.userId, leaving.id)),
          ),
          requests: yield* db.query((d) =>
            d.select().from(urlIngestRequests).where(eq(urlIngestRequests.createdBy, leaving.id)),
          ),
          vault: yield* db.query((d) =>
            d.select().from(vaults).where(eq(vaults.id, stayingVault.id)),
          ),
        };
      }).pipe(Effect.orDie),
    );
    expect(left.memberships).toHaveLength(0);
    expect(left.proposals).toHaveLength(0);
    expect(left.requests).toHaveLength(0);
    expect(left.vault).toHaveLength(1);
  });

  it("finishes an account deletion that stopped right after marking the user", async () => {
    await signIn("interrupted@example.com");
    await signIn("bystander@example.com");
    const interrupted = await userByEmail("interrupted@example.com");
    const bystander = await userByEmail("bystander@example.com");
    const ownedVault = firstRow(await ownedVaults(interrupted.id), "owned vault");
    const bystanderVault = firstRow(await ownedVaults(bystander.id), "bystander vault");

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(bystanderVault.id).write((d) =>
          d.insert(vaultMemberships).values({
            id: uuid(randomUUID()),
            userId: interrupted.id,
            role: "VIEWER",
          }),
        );
        yield* db.account.write((d) =>
          d.update(users).set({ deletedAt: new Date() }).where(eq(users.id, interrupted.id)),
        );
      }).pipe(Effect.orDie),
    );

    await runDb(Effect.flatMap(VaultDeletion, (service) => service.reconcileOnce()));

    const after = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const files = yield* VaultFiles;
        return {
          user: yield* db.account.query((d) =>
            d.select().from(users).where(eq(users.id, interrupted.id)),
          ),
          ownedFile: yield* files.find(ownedVault.id),
          memberships: yield* db
            .vault(bystanderVault.id)
            .query((d) =>
              d.select().from(vaultMemberships).where(eq(vaultMemberships.userId, interrupted.id)),
            ),
          bystanderVaults: yield* ownedVaultsEffect(bystander.id),
        };
      }).pipe(Effect.orDie),
    );
    expect(after.user).toHaveLength(0);
    expect(Option.isNone(after.ownedFile)).toBe(true);
    expect(after.memberships).toHaveLength(0);
    expect(after.bystanderVaults).toHaveLength(1);
  });
});
