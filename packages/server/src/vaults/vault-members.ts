import {
  AccountDatabase,
  type TransactionClient,
  users,
  VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import {
  type AssignableMemberRole,
  BadRequest,
  type Email,
  type Forbidden,
  type MemberPage,
  type MemberWithEmail,
  newUuid,
  normalizeEmail,
  NotFound,
  type OwnershipTransfer,
  type PageParams,
  type Uuid,
} from "@great-minds/domain";
import { eq, inArray } from "drizzle-orm";
import { Cause, Context, Effect, Layer } from "effect";

import { AppConfig } from "../platform/config.ts";
import { StructuredLogger } from "../platform/logging.ts";
import { Mailer } from "../platform/mailer.ts";
import { pageEnvelope } from "../platform/pagination.ts";
import {
  type DbMemberRole,
  lockOwnedVault,
  memberRole,
  ownedFile,
  roleFromDb,
  roleToDb,
  VaultAccessService,
} from "./vault-access.ts";

type VaultMembersShape = {
  readonly list: (
    userId: Uuid,
    vaultId: Uuid,
    params: PageParams,
  ) => Effect.Effect<MemberPage, Forbidden>;
  readonly invite: (
    userId: Uuid,
    vaultId: Uuid,
    input: { readonly email: Email; readonly role?: AssignableMemberRole },
  ) => Effect.Effect<MemberWithEmail, BadRequest | Forbidden>;
  readonly updateRole: (
    userId: Uuid,
    vaultId: Uuid,
    memberUserId: Uuid,
    role: AssignableMemberRole,
  ) => Effect.Effect<MemberWithEmail, BadRequest | Forbidden | NotFound>;
  readonly remove: (
    userId: Uuid,
    vaultId: Uuid,
    memberUserId: Uuid,
  ) => Effect.Effect<void, BadRequest | Forbidden | NotFound>;
  readonly transferOwnership: (
    userId: Uuid,
    vaultId: Uuid,
    input: OwnershipTransfer,
  ) => Effect.Effect<void, BadRequest | Forbidden>;
};

export class VaultMembers extends Context.Service<VaultMembers, VaultMembersShape>()(
  "@great-minds/server/VaultMembers",
) {}

const memberResponse = (row: {
  readonly userId: Uuid;
  readonly email: Email | null;
  readonly role: DbMemberRole;
  readonly ownerId: Uuid;
}): MemberWithEmail => ({
  user_id: row.userId,
  email: row.email,
  role: memberRole(row.ownerId, row.userId, row.role),
});

const accountBeingDeleted = () => new BadRequest({ detail: "That account is being deleted" });

const notAMember = (vaultId: Uuid, userId: Uuid) =>
  new BadRequest({ detail: `User ${userId} is not a member of vault ${vaultId}` });

const lockTransferTarget = (tx: TransactionClient, vaultId: Uuid, userId: Uuid) =>
  Effect.gen(function* () {
    const [target] = yield* tx
      .select({ id: vaultMemberships.id })
      .from(vaultMemberships)
      .where(eq(vaultMemberships.userId, userId));
    if (target === undefined) return yield* notAMember(vaultId, userId);
  });

export const VaultMembersLive = Layer.effect(
  VaultMembers,
  Effect.gen(function* () {
    const account = yield* AccountDatabase;
    const vaultFiles = yield* VaultFiles;
    const access = yield* VaultAccessService;
    const mailer = yield* Mailer;
    const logger = yield* StructuredLogger;
    const config = yield* AppConfig;

    const ensureUser = (emailInput: Email) =>
      Effect.gen(function* () {
        const email = normalizeEmail(emailInput);
        const inserted = yield* account.write((d) =>
          d
            .insert(users)
            .values({ id: newUuid(), email })
            .onConflictDoNothing({ target: users.email })
            .returning(),
        );
        const row =
          inserted[0] ??
          (yield* account.query((d) =>
            d.select().from(users).where(eq(users.email, email)).limit(1),
          ))[0];
        return row ?? (yield* Effect.die(new Error(`user ${email} was not created or found`)));
      });

    const emailsOf = (userIds: readonly Uuid[]) =>
      userIds.length === 0
        ? Effect.succeed(new Map<Uuid, Email | null>())
        : Effect.map(
            account.query((d) =>
              d
                .select({ id: users.id, email: users.email })
                .from(users)
                .where(inArray(users.id, [...userIds])),
            ),
            (rows) => new Map(rows.map((row) => [row.id, row.email] as const)),
          );

    return {
      list: (userId, vaultId, params) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          const db = yield* vaultFiles.get(vaultId);
          const members = yield* db.query((d) =>
            d
              .select({
                userId: vaultMemberships.userId,
                role: vaultMemberships.role,
                ownerId: vaults.ownerId,
              })
              .from(vaultMemberships)
              .crossJoin(vaults),
          );
          const emails = yield* emailsOf(members.map((member) => member.userId));
          const known = members.flatMap((member) =>
            emails.has(member.userId)
              ? [{ ...member, email: emails.get(member.userId) ?? null }]
              : [],
          );
          const rank = (member: (typeof known)[number]) =>
            member.userId === member.ownerId ? 0 : 1;
          const ordered = known.toSorted((left, right) => {
            if (rank(left) !== rank(right)) return rank(left) - rank(right);
            if (left.email === right.email) return 0;
            if (left.email === null) return -1;
            if (right.email === null) return 1;
            return left.email < right.email ? -1 : 1;
          });
          return pageEnvelope(
            ordered.slice(params.offset, params.offset + params.limit).map(memberResponse),
            params,
            known.length,
          );
        }),
      invite: (userId, vaultId, input) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          const vaultDb = yield* ownedFile(vaultFiles, vaultId);
          const inviter = (yield* emailsOf([userId])).get(userId) ?? "A Great Minds user";
          const invitee = normalizeEmail(input.email);
          const target = yield* ensureUser(invitee);
          const member = yield* account.transaction(() =>
            Effect.gen(function* () {
              const [user] = yield* account.query((d) =>
                d.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, target.id)),
              );
              if (user === undefined || user.deletedAt !== null)
                return yield* accountBeingDeleted();
              return yield* vaultDb.transaction((tx) =>
                Effect.gen(function* () {
                  const vault = yield* lockOwnedVault(tx, userId, vaultId);
                  yield* tx
                    .insert(vaultMemberships)
                    .values({
                      id: newUuid(),
                      userId: target.id,
                      role: roleToDb(input.role ?? "editor"),
                    })
                    .onConflictDoNothing({ target: vaultMemberships.userId });
                  const [row] = yield* tx
                    .select({ role: vaultMemberships.role })
                    .from(vaultMemberships)
                    .where(eq(vaultMemberships.userId, target.id));
                  if (row === undefined)
                    return yield* Effect.die(new Error(`membership of ${target.id} was not saved`));
                  return {
                    vaultName: vault.name,
                    role: memberRole(vault.ownerId, target.id, row.role),
                  };
                }),
              );
            }),
          );
          yield* mailer
            .send({
              to: invitee,
              subject: `You've been invited to ${member.vaultName}`,
              body:
                `${inviter} invited you to the project "${member.vaultName}" ` +
                `on Great Minds as ${member.role}.\n\n` +
                `Sign in at ${config.publicWebUrl.origin} to access it.`,
            })
            .pipe(
              Effect.catchCause((cause) =>
                logger
                  .error("vault_member_invite_email_failed", {
                    vault_id: vaultId,
                    email: invitee,
                    role: member.role,
                    error_message: Cause.pretty(cause),
                  })
                  .pipe(Effect.andThen(Effect.failCause(cause))),
              ),
            );
          return {
            user_id: target.id,
            email: invitee,
            role: member.role,
          };
        }),
      updateRole: (userId, vaultId, memberUserId, role) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          db.transaction((tx) =>
            Effect.gen(function* () {
              const vault = yield* lockOwnedVault(tx, userId, vaultId);
              if (memberUserId === vault.ownerId) {
                return yield* new BadRequest({
                  detail: "The vault owner's role changes only through ownership transfer",
                });
              }
              const emails = yield* emailsOf([memberUserId]);
              if (!emails.has(memberUserId)) {
                return yield* new NotFound({ detail: "User not found" });
              }
              const updated = yield* tx
                .update(vaultMemberships)
                .set({ role: roleToDb(role) })
                .where(eq(vaultMemberships.userId, memberUserId))
                .returning({ role: vaultMemberships.role });
              const row = updated[0];
              if (row === undefined) {
                return yield* new NotFound({ detail: "User is not a member of this vault" });
              }
              return {
                user_id: memberUserId,
                email: emails.get(memberUserId) ?? null,
                role: roleFromDb(row.role),
              };
            }),
          ),
        ),
      remove: (userId, vaultId, memberUserId) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          db.transaction((tx) =>
            Effect.gen(function* () {
              const vault = yield* lockOwnedVault(tx, userId, vaultId);
              if (memberUserId === vault.ownerId) {
                return yield* new BadRequest({
                  detail: "The vault owner cannot be removed; transfer ownership first",
                });
              }
              const deleted = yield* tx
                .delete(vaultMemberships)
                .where(eq(vaultMemberships.userId, memberUserId))
                .returning({ id: vaultMemberships.id });
              if (deleted[0] === undefined) {
                return yield* new NotFound({ detail: "Membership not found" });
              }
            }),
          ),
        ),
      transferOwnership: (userId, vaultId, input) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          account.transaction(() =>
            db.transaction((tx) =>
              Effect.gen(function* () {
                const vault = yield* lockOwnedVault(tx, userId, vaultId);
                if (input.new_owner_user_id === vault.ownerId) {
                  return yield* new BadRequest({
                    detail: "Cannot transfer ownership to the current owner",
                  });
                }
                yield* lockTransferTarget(tx, vaultId, input.new_owner_user_id);
                const [target] = yield* account.query((d) =>
                  d
                    .select({ deletedAt: users.deletedAt })
                    .from(users)
                    .where(eq(users.id, input.new_owner_user_id)),
                );
                if (target === undefined)
                  return yield* notAMember(vaultId, input.new_owner_user_id);
                if (target.deletedAt !== null) return yield* accountBeingDeleted();
                yield* tx
                  .update(vaults)
                  .set({ ownerId: input.new_owner_user_id })
                  .where(eq(vaults.id, vaultId));
                yield* tx
                  .update(vaultMemberships)
                  .set({ role: "EDITOR" })
                  .where(eq(vaultMemberships.userId, vault.ownerId));
              }),
            ),
          ),
        ),
    } satisfies VaultMembersShape;
  }),
);
