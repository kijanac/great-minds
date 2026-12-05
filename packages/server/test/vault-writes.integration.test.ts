import { join } from "node:path";
import {
  compileCacheEntries,
  compileIntents,
  fileIngestBatches,
  fileIngestFiles,
  ideas,
  llmCostEvents,
  pipelineRuns,
  searchIndex,
  sessions,
  shares,
  sourceIncarnations,
  sourceDocuments,
  sourceProposals,
  topics,
  urlIngestRequests,
  userDocuments,
  users,
  vaultMemberships,
  vaults,
  wikiArticles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { CostLedger, CostLedgerLive } from "../src/platform/cost-ledger.ts";
import { rawFileHash } from "../src/platform/crypto.ts";
import { admitSource } from "../src/sources/source-documents.ts";
import { sourceIdForKey } from "../src/sources/source-identity.ts";
import { VaultDeletion } from "../src/deletion.ts";
import {
  initialTime,
  decodeUuid,
  id,
  currentState,
  currentFixture,
  runDb,
  resetDatabase,
  resetStorage,
  writeVaultFile,
  readVaultFile,
  fileExists,
  vaultFileExists,
  holdUncommitted,
  vaultOwnerId,
  seedSourceGraph,
  api,
  asRecord,
  costRows,
  countTable,
  useWriteEndpoints,
  reSeedBase,
} from "./fixtures/write-endpoints.ts";

describe("vault writes", () => {
  useWriteEndpoints();

  it("creates vaults, seeds config conditionally, and updates config only for owners", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", "/vaults", aliceToken, {
      name: "New Project",
      thematic_hint: "Prefer movement debates.",
      kinds: ["movement", "debate"],
    });
    expect(created.status).toBe(201);
    const createdBody = asRecord(created.body);
    const createdVaultId = String(createdBody.id);
    expect(createdBody).toMatchObject({
      name: "New Project",
      owner_id: id.alice,
    });
    expect(await readVaultFile(createdVaultId, "config.yaml")).toContain(
      "Prefer movement debates.",
    );

    await writeVaultFile(
      id.vault,
      "config.yaml",
      "thematic_hint: Old\nkinds:\n  - person\nweb_search: true\nmetadata:\n  tradition:\n    type: string\n",
    );
    const updated = await api("PATCH", `/vaults/${id.vault}/config`, aliceToken, {
      thematic_hint: "New steer",
    });
    expect(updated.status).toBe(200);
    expect(updated.body).toEqual({
      thematic_hint: "New steer",
      kinds: ["person"],
    });
    const configText = await readVaultFile(id.vault, "config.yaml");
    expect(configText).toContain("web_search: true");
    expect(configText).toContain("metadata:");

    const denied = await api("PATCH", `/vaults/${id.vault}/config`, bobToken, {
      thematic_hint: "Editor steer",
    });
    expect(denied.status).toBe(403);
    expect(denied.body).toMatchObject({ detail: "Only vault owners can perform this action" });
  });

  it("renames a vault only for its current owner without changing its content or identity", async () => {
    const { aliceToken, bobToken, carolToken, malloryToken } = currentFixture();
    const config = "thematic_hint: Original focus\nkinds: [person]\n";
    await writeVaultFile(id.vault, "config.yaml", config);
    const path = `/vaults/${id.vault}`;
    expect((await api("PATCH", path, aliceToken, { name: "  " })).status).toBe(422);
    for (const token of [bobToken, carolToken, malloryToken]) {
      expect((await api("PATCH", path, token, { name: "Denied" })).status).toBe(403);
    }
    expect((await api("PATCH", path, aliceToken, { name: "  Research Library  " })).status).toBe(
      204,
    );
    expect((await api("GET", path, aliceToken)).body).toMatchObject({
      id: id.vault,
      name: "Research Library",
      owner_id: id.alice,
      member_count: 3,
    });
    expect((await api("GET", "/vaults", aliceToken)).body).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: id.vault, name: "Research Library" }),
      ]),
    });
    expect(await readVaultFile(id.vault, "config.yaml")).toBe(config);
    expect(
      (await api("POST", `${path}/transfer-ownership`, aliceToken, { new_owner_user_id: id.bob }))
        .status,
    ).toBe(204);
    expect((await api("PATCH", path, aliceToken, { name: "Former owner" })).status).toBe(403);
    expect((await api("PATCH", path, bobToken, { name: "New owner’s library" })).status).toBe(204);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.update(vaults).set({ deletedAt: initialTime }).where(eq(vaults.id, id.vault)),
          );
      }),
    );
    expect((await api("PATCH", path, bobToken, { name: "Deleted vault" })).status).toBe(403);
  });

  it("manages members with owner guards, invite role limits, 404s, and ownership transfer", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const invalidInvite = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "new@example.com",
      role: "owner",
    });
    expect(invalidInvite.status).toBe(422);

    const invited = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "New@Example.com",
      role: "viewer",
    });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({ email: "new@example.com", role: "viewer" });
    expect(currentState().mailer.sent).toHaveLength(1);
    expect(currentState().mailer.sent[0]?.body).toContain(
      "Sign in at http://localhost:5173 to access it.",
    );

    const existingInvite = await api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "bob@example.com",
      role: "viewer",
    });
    expect(existingInvite.status).toBe(201);
    expect(existingInvite.body).toMatchObject({ email: "bob@example.com", role: "editor" });
    expect(currentState().mailer.sent.at(-1)?.body).toContain("as editor");
    const bobMemberships = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ role: vaultMemberships.role })
              .from(vaultMemberships)
              .where(eq(vaultMemberships.userId, id.bob)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(bobMemberships).toEqual([{ role: "EDITOR" }]);

    const editorDenied = await api("POST", `/vaults/${id.vault}/members`, bobToken, {
      email: "other@example.com",
      role: "editor",
    });
    expect(editorDenied.status).toBe(403);

    const missingUser = await api(
      "PUT",
      `/vaults/${id.vault}/members/00000000-0000-4000-8000-000000019999`,
      aliceToken,
      { role: "viewer" },
    );
    expect(missingUser.status).toBe(404);
    expect(missingUser.body).toMatchObject({ detail: "User not found" });

    const nonMember = await api("PUT", `/vaults/${id.vault}/members/${id.mallory}`, aliceToken, {
      role: "viewer",
    });
    expect(nonMember.status).toBe(404);
    expect(nonMember.body).toMatchObject({ detail: "User is not a member of this vault" });

    const promotedToOwner = await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, {
      role: "owner",
    });
    expect(promotedToOwner.status).toBe(422);
    const ownerDemoted = await api("PUT", `/vaults/${id.vault}/members/${id.alice}`, aliceToken, {
      role: "editor",
    });
    expect(ownerDemoted.status).toBe(400);
    const ownerRemoved = await api("DELETE", `/vaults/${id.vault}/members/${id.alice}`, aliceToken);
    expect(ownerRemoved.status).toBe(400);

    const changed = await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, {
      role: "viewer",
    });
    expect(changed.status).toBe(200);
    expect(asRecord(changed.body).role).toBe("viewer");

    const removed = await api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, aliceToken);
    expect(removed.status).toBe(204);
    const removedAgain = await api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, aliceToken);
    expect(removedAgain.status).toBe(404);

    await api("PUT", `/vaults/${id.vault}/members/${id.bob}`, aliceToken, { role: "editor" });
    const selfTransfer = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.alice,
    });
    expect(selfTransfer.status).toBe(400);

    const transferred = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    expect(transferred.status).toBe(204);
    const members = await api("GET", `/vaults/${id.vault}/members`, bobToken);
    expect(members.status).toBe(200);
    expect(members.body).toMatchObject({
      items: [
        { user_id: id.bob, role: "owner" },
        { user_id: id.alice, role: "editor" },
        { email: "new@example.com", role: "viewer" },
      ],
    });
    expect((await api("GET", `/vaults/${id.vault}/members?limit=1`, bobToken)).body).toMatchObject({
      items: [{ user_id: id.bob, role: "owner" }],
    });
  });

  it("serializes concurrent ownership transfers so a former owner cannot transfer again", async () => {
    const { aliceToken } = currentFixture();
    const transfers = [id.bob, id.carol].map((newOwner) =>
      api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
        new_owner_user_id: newOwner,
      }),
    );

    const responses = await Promise.all(transfers);
    expect(responses.map((response) => response.status).sort()).toEqual([204, 403]);
    const ownership = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        const vaultRows = yield* db
          .vault(id.vault)
          .query((d) =>
            d.select({ ownerId: vaults.ownerId }).from(vaults).where(eq(vaults.id, id.vault)),
          )
          .pipe(Effect.orDie);
        const previousOwnerRows = yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ role: vaultMemberships.role })
              .from(vaultMemberships)
              .where(eq(vaultMemberships.userId, id.alice)),
          )
          .pipe(Effect.orDie);
        return {
          ownerId: vaultRows[0]?.ownerId,
          previousOwnerRole: previousOwnerRows[0]?.role,
        };
      }),
    );
    expect([id.bob, id.carol]).toContain(ownership.ownerId);
    expect(ownership.previousOwnerRole).toBe("EDITOR");
  });

  it("refuses a transfer to an account whose deletion committed first", async () => {
    const { aliceToken } = currentFixture();
    const commitDeletion = await holdUncommitted(
      (db) => db.account,
      (tx) =>
        tx
          .update(users)
          .set({ deletedAt: sql`now()` })
          .where(eq(users.id, id.bob)),
    );
    const transfer = api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    await commitDeletion();
    const response = await transfer;
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ detail: "That account is being deleted" });
    expect(await vaultOwnerId(id.vault)).toBe(id.alice);
  });

  it("refuses an invite to an account whose deletion committed first", async () => {
    const { aliceToken } = currentFixture();
    const commitDeletion = await holdUncommitted(
      (db) => db.account,
      (tx) =>
        tx
          .update(users)
          .set({ deletedAt: sql`now()` })
          .where(eq(users.id, id.mallory)),
    );
    const invite = api("POST", `/vaults/${id.vault}/members`, aliceToken, {
      email: "mallory@example.com",
    });
    await commitDeletion();
    const response = await invite;
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ detail: "That account is being deleted" });
    const memberships = await runDb(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) =>
            d
              .select({ id: vaultMemberships.id })
              .from(vaultMemberships)
              .where(eq(vaultMemberships.userId, id.mallory)),
          ),
      ),
    );
    expect(memberships).toEqual([]);
    expect(currentState().mailer.sent).toHaveLength(0);
  });

  it("refuses vault access and transfer once vault deletion committed, then finishes cleanup", async () => {
    const { aliceToken, bobToken } = currentFixture();
    await writeVaultFile(id.vault, "raw/docs/kept.md", "# Kept until cleanup\n");
    const commitDeletion = await holdUncommitted(
      (db) => db.vault(id.vault),
      (tx) =>
        tx
          .update(vaults)
          .set({ deletedAt: sql`now()` })
          .where(eq(vaults.id, id.vault)),
    );
    const transfer = api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    await commitDeletion();
    const response = await transfer;
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ detail: "This vault is being deleted" });
    const members = await api("GET", `/vaults/${id.vault}/members`, aliceToken);
    expect(members.body).toMatchObject({ detail: "This vault is being deleted" });
    const bobVaults = await api("GET", "/vaults", bobToken);
    expect(bobVaults.body).toMatchObject({ items: [], pagination: { total: 0 } });
    expect(await vaultFileExists(id.vault, "raw/docs/kept.md")).toBe(true);

    const reconciled = await runDb(
      Effect.flatMap(VaultDeletion, (service) => service.reconcileOnce()),
    );
    expect(reconciled).toBe(1);
    expect(await vaultOwnerId(id.vault)).toBeUndefined();
    expect(await vaultFileExists(id.vault, "raw/docs/kept.md")).toBe(false);
  });

  it("keeps a vault transferred away before its previous owner deletes their account", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const transferred = await api("POST", `/vaults/${id.vault}/transfer-ownership`, aliceToken, {
      new_owner_user_id: id.bob,
    });
    expect(transferred.status).toBe(204);
    const deleted = await api("DELETE", "/auth/me", aliceToken, { confirm: "DELETE" });
    expect(deleted.status).toBe(204);

    expect(await vaultOwnerId(id.vault)).toBe(id.bob);
    const detail = await api("GET", `/vaults/${id.vault}`, bobToken);
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ role: "owner", member_count: 2 });
  });

  it("returns 403 to non-members on new vault write endpoints", async () => {
    const { malloryToken } = currentFixture();
    await seedSourceGraph();

    const responses = await Promise.all([
      api("PATCH", `/vaults/${id.vault}/config`, malloryToken, { thematic_hint: "Denied" }),
      api("POST", `/vaults/${id.vault}/members`, malloryToken, {
        email: "blocked@example.com",
        role: "editor",
      }),
      api("PUT", `/vaults/${id.vault}/members/${id.bob}`, malloryToken, { role: "viewer" }),
      api("DELETE", `/vaults/${id.vault}/members/${id.carol}`, malloryToken),
      api("POST", `/vaults/${id.vault}/transfer-ownership`, malloryToken, {
        new_owner_user_id: id.bob,
      }),
      api("DELETE", `/vaults/${id.vault}`, malloryToken),
      api("POST", `/vaults/${id.vault}/proposals`, malloryToken, {
        content: "blocked",
        content_type: "texts",
      }),
      api("GET", `/vaults/${id.vault}/proposals`, malloryToken),
      api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, malloryToken),
      api("POST", `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`, malloryToken),
    ]);

    expect(responses.map((response) => response.status)).toEqual(
      Array.from({ length: responses.length }, () => 403),
    );
  });

  it("deletes vault DB cascades, uploads and link imports included, and local storage, keeping spend", async () => {
    const { aliceToken } = currentFixture();
    await seedSourceGraph();
    await writeVaultFile(id.vault, "wiki/capital.md", "# Capital\n");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.run,
              trigger: "manual",
              status: "completed",
              currentPhase: "render",
              completedAt: new Date(),
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) => d.insert(compileIntents).values({ pipelineRunId: id.run }))
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values([
              {
                id: id.deleteUploadRun,
                trigger: "staged_files",
                status: "completed",
                currentPhase: "publish",
                completedAt: new Date(),
              },
              {
                id: id.deleteUrlRun,
                trigger: "url",
                status: "completed",
                currentPhase: "publish",
                completedAt: new Date(),
              },
            ]),
          )
          .pipe(Effect.orDie);
        yield* db.vault(id.vault).transaction((tx) =>
          Effect.gen(function* () {
            const uploaded = yield* admitSource(
              tx,
              sourceIdForKey(id.vault, "upload:deleted-vault"),
              "raw/docs/uploaded.md",
            );
            yield* tx.insert(fileIngestBatches).values({
              id: id.deleteUploadRun,
              createdBy: id.alice,
              status: "completed",
              expiresAt: initialTime,
              committedAt: initialTime,
              completedAt: initialTime,
            });
            yield* tx.insert(fileIngestFiles).values({
              batchId: id.deleteUploadRun,
              position: 0,
              hash: rawFileHash(Buffer.from("uploaded")),
              name: "uploaded.md",
              size: 8,
              mimetype: "text/markdown",
              needsCompile: true,
              status: "completed",
              uploadedAt: initialTime,
              completedAt: initialTime,
              sourceIncarnationId: uploaded.incarnationId,
            });
            const linked = yield* admitSource(
              tx,
              sourceIdForKey(id.vault, "url:https://example.test/deleted-vault"),
              "raw/docs/linked.md",
            );
            yield* tx.insert(urlIngestRequests).values({
              id: id.deleteUrlRun,
              createdBy: id.alice,
              canonicalUrl: "https://example.test/deleted-vault",
              sourceIncarnationId: linked.incarnationId,
            });
          }),
        );
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileCacheEntries).values({
              id: id.cache,
              phase: "extract",
              cacheKey: "k",
              value: {},
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(llmCostEvents).values({
              id: id.cost,
              userId: id.alice,
              vaultId: id.vault,
              eventType: "query.stream",
              costUsd: "0.010000",
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(sessions).values({
              id: id.session,
              vaultId: id.vault,
              userId: id.alice,
              query: "What is capital?",
              createdAt: initialTime,
              updatedAt: initialTime,
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(userDocuments).values({
              id: id.reference,
              userId: id.alice,
              filePath: "references/kept.md",
              fileHash: "file-hash",
              bodyHash: "body-hash",
              title: "Kept reference",
            }),
          )
          .pipe(Effect.orDie);
        yield* db.account
          .write((d) =>
            d.insert(shares).values([
              {
                id: id.sessionShare,
                token: "session-share-token",
                subjectKind: "session",
                subjectId: decodeUuid(id.session),
                createdBy: id.alice,
              },
              {
                id: id.referenceShare,
                token: "reference-share-token",
                subjectKind: "reference",
                subjectId: id.reference,
                createdBy: id.alice,
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const deleted = await api("DELETE", `/vaults/${id.vault}`, aliceToken);
    expect(deleted.status).toBe(204);
    expect(await countTable(vaults)).toBe(0);
    expect(await countTable(vaultMemberships)).toBe(0);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(wikiArticles)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topics)).toBe(0);
    expect(await countTable(sessions)).toBe(1);
    expect(await countTable(sourceProposals)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    expect(await countTable(pipelineRuns)).toBe(0);
    expect(await countTable(fileIngestFiles)).toBe(0);
    expect(await countTable(urlIngestRequests)).toBe(0);
    expect(await countTable(sourceIncarnations)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileCacheEntries)).toBe(0);
    expect(await costRows()).toEqual([
      { userId: id.alice, vaultId: id.vault, costUsd: "0.010000" },
    ]);
    const remainingShares = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db.account
          .query((d) => d.select({ id: shares.id }).from(shares))
          .pipe(Effect.orDie);
      }),
    );
    expect(remainingShares.map((row) => row.id)).toEqual([id.referenceShare]);
    expect(await countTable(userDocuments)).toBe(1);
    expect(await fileExists(join(currentState().storageRoot, "vaults", id.vault))).toBe(false);

    await resetDatabase();
    await resetStorage();
    await reSeedBase();
    await writeVaultFile(id.vault, "raw/docs/auth-cleanup.md", "cleanup");
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.account
          .write((d) =>
            d.insert(llmCostEvents).values({
              userId: id.alice,
              vaultId: id.vault,
              eventType: "query.stream",
              costUsd: "0.010000",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );
    const authDelete = await api("DELETE", "/auth/me", currentFixture().aliceToken, {
      confirm: "DELETE",
    });
    expect(authDelete.status).toBe(204);
    expect(await fileExists(join(currentState().storageRoot, "vaults", id.vault))).toBe(false);

    // A model call still in flight when the account went finishes and records its cost.
    await runDb(
      Effect.gen(function* () {
        const ledger = yield* CostLedger;
        const entry = {
          vaultId: id.vault,
          eventType: "compile",
          phase: "extract",
          model: "m",
        } as const;
        yield* ledger.record({ ...entry, userId: id.alice, promptTokens: 1, costUsd: 0.02 });
        yield* ledger.record({ ...entry, promptTokens: 1, costUsd: 0.03 });
      }).pipe(Effect.provide(CostLedgerLive)),
    );
    expect(await costRows()).toEqual([
      { userId: null, vaultId: id.vault, costUsd: "0.010000" },
      { userId: null, vaultId: id.vault, costUsd: "0.020000" },
      { userId: null, vaultId: id.vault, costUsd: "0.030000" },
    ]);
  });
});
