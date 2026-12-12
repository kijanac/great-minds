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
import { Brand, Context, Effect, Layer, Option } from "effect";

export type DbMemberRole = typeof vaultMemberships.$inferSelect.role;

export type MemberGrant = {
  readonly vaultId: Uuid;
  readonly userId: Uuid;
  readonly role: MemberRole;
} & Brand.Brand<"VaultGrant">;
export type EditorGrant = MemberGrant & { readonly role: "editor" | "owner" };
export type OwnerGrant = MemberGrant & { readonly role: "owner" };

const memberGrant = Brand.nominal<MemberGrant>();
const editorGrant = Brand.nominal<EditorGrant>();
const ownerGrant = Brand.nominal<OwnerGrant>();

type VaultAccessServiceShape = {
  readonly membership: (
    userId: Uuid,
    vaultId: Uuid,
  ) => Effect.Effect<Option.Option<MemberGrant>, Forbidden>;
  readonly requireMember: (
    userId: Uuid,
    vaultId: Uuid,
    detail?: string,
  ) => Effect.Effect<MemberGrant, Forbidden>;
  readonly requireEditor: (userId: Uuid, vaultId: Uuid) => Effect.Effect<EditorGrant, Forbidden>;
  readonly requireOwner: (userId: Uuid, vaultId: Uuid) => Effect.Effect<OwnerGrant, Forbidden>;
};

export class VaultAccessService extends Context.Service<
  VaultAccessService,
  VaultAccessServiceShape
>()("@great-minds/server/VaultAccessService") {}

const currentUser = Effect.map(CurrentAuth, (current) => current.user_id);

export const grantMember = (vaultId: Uuid, detail?: string) =>
  Effect.gen(function* () {
    const access = yield* VaultAccessService;
    return yield* access.requireMember(yield* currentUser, vaultId, detail);
  });
export const grantEditor = (vaultId: Uuid) =>
  Effect.gen(function* () {
    const access = yield* VaultAccessService;
    return yield* access.requireEditor(yield* currentUser, vaultId);
  });
export const grantOwner = (vaultId: Uuid) =>
  Effect.gen(function* () {
    const access = yield* VaultAccessService;
    return yield* access.requireOwner(yield* currentUser, vaultId);
  });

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
      .select({ name: vaults.name, ownerId: vaults.ownerId, deletedAt: vaults.deletedAt })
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

const vaultMember = (db: ReadClient | TransactionClient, userId: Uuid, guard?: SQL) =>
  db
    .select({ role: vaultMemberships.role, ownerId: vaults.ownerId, deletedAt: vaults.deletedAt })
    .from(vaultMemberships)
    .crossJoin(vaults)
    .where(and(eq(vaultMemberships.userId, userId), guard))
    .limit(1);

export const liveVaultMember = (db: ReadClient | TransactionClient, userId: Uuid) =>
  exists(vaultMember(db, userId, isNull(vaults.deletedAt)));

export const isLiveMember = (vaultFiles: VaultFiles["Service"], userId: Uuid, vaultId: Uuid) =>
  Effect.flatMap(vaultFiles.find(vaultId), (file) =>
    Option.isNone(file)
      ? Effect.succeed(false)
      : Effect.map(
          file.value.query((d) => vaultMember(d, userId, isNull(vaults.deletedAt))),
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
        const [row] = yield* file.value.query((d) => vaultMember(d, userId));
        return row;
      });
    const scopeOf = (
      userId: Uuid,
      vaultId: Uuid,
      row: { readonly ownerId: Uuid; readonly role: DbMemberRole },
    ) => memberGrant({ vaultId, userId, role: memberRole(row.ownerId, userId, row.role) });

    const membership = (userId: Uuid, vaultId: Uuid) =>
      reachable(userId, vaultId).pipe(
        Effect.map((row) =>
          row === undefined || row.deletedAt !== null
            ? Option.none()
            : Option.some(scopeOf(userId, vaultId, row)),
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
          const { role } = yield* requireMember(userId, vaultId, ownerOnly().detail);
          if (role !== "owner") return yield* ownerOnly();
          return ownerGrant({ vaultId, userId, role });
        }),
      requireEditor: (userId, vaultId) =>
        Effect.gen(function* () {
          const { role } = yield* requireMember(userId, vaultId, editorOnly().detail);
          if (role === "viewer") return yield* editorOnly();
          return editorGrant({ vaultId, userId, role });
        }),
    } satisfies VaultAccessServiceShape;
  }),
);
