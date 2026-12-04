import {
  type ReadClient,
  type TransactionClient,
  type VaultDatabase,
  VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import {
  type AssignableMemberRole,
  credentialName,
  CurrentAuth,
  Forbidden,
  type MemberRole,
  type Uuid,
} from "@great-minds/domain";
import { and, eq, exists, isNull, type SQL } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";

export type DbMemberRole = typeof vaultMemberships.$inferSelect.role;

type VaultScope = {
  readonly vaultId: Uuid;
  readonly userId: Uuid;
  readonly role: MemberRole;
};

type VaultAccessServiceShape = {
  readonly membership: (userId: Uuid, vaultId: Uuid) => Effect.Effect<VaultScope | null, Forbidden>;
  readonly requireMember: (
    userId: Uuid,
    vaultId: Uuid,
    detail?: string,
  ) => Effect.Effect<VaultScope, Forbidden>;
  readonly requireEditor: (userId: Uuid, vaultId: Uuid) => Effect.Effect<VaultScope, Forbidden>;
  readonly requireOwner: (userId: Uuid, vaultId: Uuid) => Effect.Effect<VaultScope, Forbidden>;
};

export class VaultAccessService extends Context.Service<
  VaultAccessService,
  VaultAccessServiceShape
>()("@great-minds/server/VaultAccessService") {}

export const roleFromDb = (role: DbMemberRole): AssignableMemberRole => {
  switch (role) {
    case "EDITOR":
      return "editor";
    case "VIEWER":
      return "viewer";
  }
};

export const memberRole = (ownerId: Uuid, userId: Uuid, role: DbMemberRole): MemberRole =>
  ownerId === userId ? "owner" : roleFromDb(role);

export const roleToDb = (role: AssignableMemberRole): DbMemberRole => {
  switch (role) {
    case "editor":
      return "EDITOR";
    case "viewer":
      return "VIEWER";
  }
};

const editorOnly = () =>
  new Forbidden({ detail: "Only vault editors or owners can perform this action" });

export const ownerOnly = () =>
  new Forbidden({ detail: "Only vault owners can perform this action" });

export const vaultBeingDeleted = () => new Forbidden({ detail: "This vault is being deleted" });

export const lockOwnedVault = (tx: TransactionClient, userId: Uuid, vaultId: Uuid) =>
  Effect.gen(function* () {
    const [vault] = yield* tx
      .select({ ownerId: vaults.ownerId, deletedAt: vaults.deletedAt })
      .from(vaults)
      .where(eq(vaults.id, vaultId));
    if (vault?.ownerId !== userId) return yield* ownerOnly();
    if (vault.deletedAt !== null) return yield* vaultBeingDeleted();
    return vault;
  });

export const vaultRow = (db: VaultDatabase) =>
  Effect.map(
    db.query((d) => d.select().from(vaults).where(eq(vaults.id, db.vaultId)).limit(1)),
    (rows) => rows[0],
  );

export const ownedFile = (vaultFiles: VaultFiles["Service"], vaultId: Uuid) =>
  Effect.flatMap(vaultFiles.find(vaultId), (found) =>
    Option.isNone(found) ? Effect.fail(ownerOnly()) : Effect.succeed(found.value),
  );

export const credentialVaults = Effect.map(Effect.serviceOption(CurrentAuth), (current) =>
  Option.isSome(current) && current.value.scope !== null
    ? Option.some({ ids: current.value.scope.vault_ids, name: credentialName(current.value) })
    : Option.none(),
);

export const credentialVaultIds = Effect.map(credentialVaults, (limited) =>
  Option.isSome(limited) ? limited.value.ids : null,
);

const vaultMember = (
  db: ReadClient | TransactionClient,
  userId: Uuid,
  vaultId: Uuid,
  guard?: SQL,
) =>
  db
    .select({ role: vaultMemberships.role, ownerId: vaults.ownerId, deletedAt: vaults.deletedAt })
    .from(vaultMemberships)
    .innerJoin(vaults, eq(vaults.id, vaultMemberships.vaultId))
    .where(and(eq(vaultMemberships.userId, userId), eq(vaultMemberships.vaultId, vaultId), guard))
    .limit(1);

export const liveVaultMember = (db: ReadClient | TransactionClient, userId: Uuid, vaultId: Uuid) =>
  exists(vaultMember(db, userId, vaultId, isNull(vaults.deletedAt)));

export const isLiveMember = (vaultFiles: VaultFiles["Service"], userId: Uuid, vaultId: Uuid) =>
  Effect.flatMap(vaultFiles.find(vaultId), (file) =>
    Option.isNone(file)
      ? Effect.succeed(false)
      : Effect.map(
          file.value.query((d) => vaultMember(d, userId, vaultId, isNull(vaults.deletedAt))),
          (rows) => rows.length > 0,
        ),
  );

export const VaultAccessServiceLive = Layer.effect(
  VaultAccessService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;

    const reachable = (userId: Uuid, vaultId: Uuid) =>
      Effect.gen(function* () {
        const limited = yield* credentialVaults;
        if (
          Option.isSome(limited) &&
          limited.value.ids !== null &&
          !limited.value.ids.includes(vaultId)
        )
          return yield* new Forbidden({ detail: `${limited.value.name} can't reach this vault.` });
        const file = yield* vaultFiles.find(vaultId);
        if (Option.isNone(file)) return undefined;
        const [row] = yield* file.value.query((d) => vaultMember(d, userId, vaultId));
        return row;
      });
    const scopeOf = (
      userId: Uuid,
      vaultId: Uuid,
      row: { readonly ownerId: Uuid; readonly role: DbMemberRole },
    ): VaultScope => ({ vaultId, userId, role: memberRole(row.ownerId, userId, row.role) });

    const membership = (userId: Uuid, vaultId: Uuid) =>
      reachable(userId, vaultId).pipe(
        Effect.map((row) =>
          row === undefined || row.deletedAt !== null ? null : scopeOf(userId, vaultId, row),
        ),
      );

    const requireMember = (
      userId: Uuid,
      vaultId: Uuid,
      detail = "Only vault members can perform this action",
    ) =>
      Effect.gen(function* () {
        const row = yield* reachable(userId, vaultId);
        if (row === undefined) return yield* new Forbidden({ detail });
        if (row.deletedAt !== null) return yield* vaultBeingDeleted();
        return scopeOf(userId, vaultId, row);
      });

    return {
      membership,
      requireMember,
      requireOwner: (userId, vaultId) =>
        Effect.gen(function* () {
          const scope = yield* requireMember(userId, vaultId, ownerOnly().detail);
          if (scope.role !== "owner") return yield* ownerOnly();
          return scope;
        }),
      requireEditor: (userId, vaultId) =>
        Effect.gen(function* () {
          const scope = yield* requireMember(userId, vaultId, editorOnly().detail);
          if (scope.role === "viewer") return yield* editorOnly();
          return scope;
        }),
    } satisfies VaultAccessServiceShape;
  }),
);
