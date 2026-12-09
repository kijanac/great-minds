import {
  type DrizzleClient,
  oidcIdentities,
  type TransactionClient,
  users,
} from "@great-minds/database";
import { type Email, newUuid, type Uuid } from "@great-minds/domain";
import { and, eq, isNotNull, isNull, notExists, or, sql } from "drizzle-orm";
import { Effect } from "effect";

type Writer = DrizzleClient | TransactionClient;

export const accountIdentity = eq(oidcIdentities.userId, users.id);
export const activeAccount = and(
  isNull(users.deletedAt),
  or(isNull(oidcIdentities.id), eq(oidcIdentities.access, "granted")),
);
export const accountModelAccess =
  sql`coalesce(${oidcIdentities.access} = 'granted', ${users.sponsored})`.mapWith(Boolean);

export const findOrCreateUser = (client: Writer, email: Email) =>
  Effect.gen(function* () {
    const [created] = yield* client
      .insert(users)
      .values({ id: newUuid(), email })
      .onConflictDoNothing({ target: users.email })
      .returning();
    if (created !== undefined) return created;
    const [found] = yield* client.select().from(users).where(eq(users.email, email)).limit(1);
    return found ?? (yield* Effect.die(new Error(`user ${email} was not created or found`)));
  });

export const createAnonymousUser = (client: Writer, userId: Uuid) =>
  client.insert(users).values({ id: userId, email: null });

export const setUserSponsored = (client: Writer, userId: Uuid, sponsored: boolean) =>
  client
    .update(users)
    .set({ sponsored })
    .where(
      and(
        eq(users.id, userId),
        notExists(
          client.select({ id: oidcIdentities.id }).from(oidcIdentities).where(accountIdentity),
        ),
      ),
    )
    .returning({ id: users.id });

export const markUserDeleted = (client: Writer, userId: Uuid) =>
  client
    .update(users)
    .set({ deletedAt: sql`coalesce(${users.deletedAt}, now())` })
    .where(eq(users.id, userId))
    .returning({ id: users.id });

export const deleteMarkedUser = (client: Writer, userId: Uuid) =>
  client.delete(users).where(and(eq(users.id, userId), isNotNull(users.deletedAt)));
