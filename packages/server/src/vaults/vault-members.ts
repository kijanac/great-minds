import {
  AccountDatabase,
  inUuidArray,
  oidcIdentities,
  type ReadClient,
  type TransactionClient,
  users,
  VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import {
  type AssignableMemberRole,
  BadRequest,
  type Forbidden,
  type MemberAccount,
  type MemberCandidatePage,
  type MemberCandidateQuery,
  type MembershipAdd,
  type MemberPage,
  type MemberWithEmail,
  normalizeEmail,
  NotFound,
  type OwnershipTransfer,
  type PageParams,
  type Uuid,
} from "@great-minds/domain";
import { and, eq, not, type SQL, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option } from "effect";

import { AppConfig } from "../platform/config.ts";
import { pageEnvelope } from "../platform/pagination.ts";
import {
  lockOwnedVault,
  memberRole,
  ownedFile,
  type OwnerGrant,
  roleFromDb,
  roleToDb,
} from "./vault-access.ts";
import { accountIdentity, activeAccount } from "../accounts/user-state.ts";
import { addMember, removeMember, setMemberRole, transferVault } from "./vault-state.ts";

type VaultMembersShape = {
  readonly list: (grant: OwnerGrant, params: PageParams) => Effect.Effect<MemberPage, Forbidden>;
  readonly candidates: (
    grant: OwnerGrant,
    query: MemberCandidateQuery,
  ) => Effect.Effect<MemberCandidatePage, Forbidden>;
  readonly add: (
    grant: OwnerGrant,
    input: MembershipAdd,
  ) => Effect.Effect<MemberWithEmail, BadRequest | Forbidden>;
  readonly updateRole: (
    grant: OwnerGrant,
    memberUserId: Uuid,
    role: AssignableMemberRole,
  ) => Effect.Effect<MemberWithEmail, BadRequest | Forbidden | NotFound>;
  readonly remove: (
    grant: OwnerGrant,
    memberUserId: Uuid,
  ) => Effect.Effect<void, BadRequest | Forbidden | NotFound>;
  readonly transferOwnership: (
    grant: OwnerGrant,
    input: OwnershipTransfer,
  ) => Effect.Effect<void, BadRequest | Forbidden>;
};

export class VaultMembers extends Context.Service<VaultMembers, VaultMembersShape>()(
  "@great-minds/server/VaultMembers",
) {}

const personFields = { user_id: users.id, email: users.email, name: oidcIdentities.name };
const personResponse = ({
  name,
  ...person
}: { readonly name: string | null } & Omit<MemberAccount, "name">): MemberAccount =>
  name === null ? person : { ...person, name };

const accountUnavailable = () =>
  new BadRequest({ detail: "This person doesn't have server access." });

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
    const config = yield* AppConfig;
    const issuer =
      config.signInMethods.has("oidc") && Option.isSome(config.oidc)
        ? config.oidc.value.issuer.href
        : null;
    const admitted = and(
      activeAccount,
      issuer === null ? undefined : eq(oidcIdentities.issuer, issuer),
    );
    const people = (db: ReadClient, filter: SQL | undefined) =>
      db.select(personFields).from(users).leftJoin(oidcIdentities, accountIdentity).where(filter);

    return {
      list: ({ vaultId }, params) =>
        Effect.gen(function* () {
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
          const accounts = yield* account.query((d) =>
            people(
              d,
              inUuidArray(
                users.id,
                members.map((member) => member.userId),
              ),
            ).orderBy(users.email, users.id),
          );
          const byId = new Map(members.map((member) => [member.userId, member]));
          const entries = accounts.flatMap((person): MemberWithEmail[] => {
            const member = byId.get(person.user_id);
            return member === undefined
              ? []
              : [
                  {
                    ...personResponse(person),
                    role: memberRole(member.ownerId, member.userId, member.role),
                  },
                ];
          });
          const owner = entries.find((entry) => entry.role === "owner");
          const ordered =
            owner === undefined ? entries : [owner, ...entries.filter((entry) => entry !== owner)];
          return pageEnvelope(
            ordered.slice(params.offset, params.offset + params.limit),
            params,
            ordered.length,
          );
        }),
      candidates: ({ vaultId }, query) =>
        Effect.gen(function* () {
          if (issuer === null && query.email === undefined) return pageEnvelope([], query, 0);
          const db = yield* vaultFiles.get(vaultId);
          const members = yield* db.query((d) =>
            d.select({ id: vaultMemberships.userId }).from(vaultMemberships),
          );
          const rows = yield* account.query((d) =>
            people(
              d,
              and(
                admitted,
                query.email === undefined
                  ? undefined
                  : eq(users.email, normalizeEmail(query.email)),
                not(
                  inUuidArray(
                    users.id,
                    members.map((member) => member.id),
                  ),
                ),
              ),
            ).orderBy(sql`lower(coalesce(${oidcIdentities.name}, ${users.email}))`, users.id),
          );
          return pageEnvelope(
            rows.slice(query.offset, query.offset + query.limit).map(personResponse),
            query,
            rows.length,
          );
        }),
      add: ({ userId, vaultId }, input) =>
        Effect.gen(function* () {
          const vaultDb = yield* ownedFile(vaultFiles, vaultId);
          return yield* account.transaction((accountTx) =>
            Effect.gen(function* () {
              const [person] = yield* people(accountTx, and(admitted, eq(users.id, input.user_id)));
              if (person === undefined) return yield* accountUnavailable();
              return yield* vaultDb.transaction((tx) =>
                Effect.gen(function* () {
                  const vault = yield* lockOwnedVault(tx, userId, vaultId);
                  yield* addMember(tx, person.user_id, roleToDb(input.role));
                  const [row] = yield* tx
                    .select({ role: vaultMemberships.role })
                    .from(vaultMemberships)
                    .where(eq(vaultMemberships.userId, person.user_id));
                  if (row === undefined)
                    return yield* Effect.die(
                      new Error(`membership of ${person.user_id} was not saved`),
                    );
                  return {
                    ...personResponse(person),
                    role: memberRole(vault.ownerId, person.user_id, row.role),
                  };
                }),
              );
            }),
          );
        }),
      updateRole: ({ userId, vaultId }, memberUserId, role) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          db.transaction((tx) =>
            Effect.gen(function* () {
              const vault = yield* lockOwnedVault(tx, userId, vaultId);
              if (memberUserId === vault.ownerId) {
                return yield* new BadRequest({
                  detail: "The vault owner's role changes only through ownership transfer",
                });
              }
              const [person] = yield* account.query((d) => people(d, eq(users.id, memberUserId)));
              if (person === undefined) {
                return yield* new NotFound({ detail: "User not found" });
              }
              const updated = yield* setMemberRole(tx, memberUserId, roleToDb(role));
              const row = updated[0];
              if (row === undefined) {
                return yield* new NotFound({ detail: "User is not a member of this vault" });
              }
              return {
                ...personResponse(person),
                role: roleFromDb(row.role),
              };
            }),
          ),
        ),
      remove: ({ userId, vaultId }, memberUserId) =>
        Effect.flatMap(ownedFile(vaultFiles, vaultId), (db) =>
          db.transaction((tx) =>
            Effect.gen(function* () {
              const vault = yield* lockOwnedVault(tx, userId, vaultId);
              if (memberUserId === vault.ownerId) {
                return yield* new BadRequest({
                  detail: "The vault owner cannot be removed; transfer ownership first",
                });
              }
              const deleted = yield* removeMember(tx, memberUserId);
              if (deleted[0] === undefined) {
                return yield* new NotFound({ detail: "Membership not found" });
              }
            }),
          ),
        ),
      transferOwnership: ({ userId, vaultId }, input) =>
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
                  people(d, and(admitted, eq(users.id, input.new_owner_user_id))),
                );
                if (target === undefined) return yield* accountUnavailable();
                yield* transferVault(tx, vaultId, vault.ownerId, input.new_owner_user_id);
              }),
            ),
          ),
        ),
    } satisfies VaultMembersShape;
  }),
);
