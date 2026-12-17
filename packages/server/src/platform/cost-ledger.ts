import {
  AccountDatabase,
  type DatabaseHandle,
  llmCostEvents,
  replies,
  sessions,
  users,
  type VaultDatabase,
  VaultFiles,
  vaults,
} from "@great-minds/database";
import type { SessionId, Uuid } from "@great-minds/domain";
import { eq, sql } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

export type CostScope = {
  readonly vaultId: Uuid;
  readonly runId?: Uuid;
  readonly sessionId?: SessionId;
  readonly replyId?: Uuid | undefined;
  readonly userId?: Uuid;
  readonly eventType: "compile" | "query.embed" | "query.title";
  readonly phase: string;
  readonly correlationId?: string;
};

export type CostEntry = CostScope & {
  readonly model: string;
  readonly promptTokens: number | undefined;
  readonly costUsd: number;
};

type CostLedgerShape = {
  readonly record: (entry: CostEntry) => Effect.Effect<void>;
};

export class CostLedger extends Context.Service<CostLedger, CostLedgerShape>()(
  "@great-minds/server/CostLedger",
) {}

// A call can finish after its account is deleted; its cost row then saves with no user.
const existingUser = (userId: Uuid) =>
  sql<Uuid | null>`(select ${users.id} from ${users} where ${eq(users.id, userId)})`;

export const ownerOf = (db: VaultDatabase) =>
  Effect.map(
    db.query((d) =>
      d.select({ ownerId: vaults.ownerId }).from(vaults).where(eq(vaults.id, db.vaultId)),
    ),
    (rows) => rows[0]?.ownerId ?? null,
  );

const existingReply = (
  replyId: Uuid | undefined,
  userId: Uuid | null,
  vaultId: Uuid | null | undefined,
) =>
  replyId === undefined
    ? null
    : sql<Uuid | null>`(select ${replies.id} from ${replies} where ${replies.id} = ${replyId} and ${replies.userId} = ${userId} and ${replies.vaultId} = ${vaultId})`;

export const saveQueryCost = (
  account: DatabaseHandle,
  userId: Uuid,
  replyId: Uuid | undefined,
  values: readonly Omit<typeof llmCostEvents.$inferInsert, "userId" | "eventType" | "replyId">[],
) =>
  account.write((d) =>
    d
      .insert(llmCostEvents)
      .values(
        values.map((row) => ({
          ...row,
          eventType: "query.stream",
          userId: existingUser(userId),
          replyId: existingReply(replyId, userId, row.vaultId),
        })),
      )
      .onConflictDoNothing(),
  );

export const insertCost = (
  account: DatabaseHandle,
  owner: Uuid | null,
  values: Omit<typeof llmCostEvents.$inferInsert, "userId">,
) =>
  account.write((d) =>
    d
      .insert(llmCostEvents)
      .values({
        ...values,
        userId: owner === null ? null : existingUser(owner),
        replyId: existingReply(values.replyId ?? undefined, owner, values.vaultId),
        sessionId:
          values.sessionId == null
            ? null
            : sql<SessionId | null>`(select ${sessions.id} from ${sessions} where ${sessions.id} = ${values.sessionId} and ${sessions.userId} = ${owner} and ${sessions.vaultId} = ${values.vaultId})`,
      }),
  );

export const vaultOwnerId = (vaultFiles: VaultFiles["Service"], vaultId: Uuid) =>
  Effect.map(
    Effect.flatMap(vaultFiles.find(vaultId), (found) =>
      found._tag === "None"
        ? Effect.succeed([])
        : found.value.query((d) =>
            d.select({ ownerId: vaults.ownerId }).from(vaults).where(eq(vaults.id, vaultId)),
          ),
    ),
    (rows) => rows[0]?.ownerId ?? null,
  );

export const CostLedgerLive = Layer.effect(
  CostLedger,
  Effect.gen(function* () {
    const db = yield* AccountDatabase;
    const vaultFiles = yield* VaultFiles;
    return {
      record: (entry) =>
        Effect.gen(function* () {
          const owner =
            entry.userId === undefined
              ? yield* vaultOwnerId(vaultFiles, entry.vaultId)
              : entry.userId;
          yield* insertCost(db, owner, {
            vaultId: entry.vaultId,
            eventType: entry.eventType,
            phase: entry.phase,
            model: entry.model,
            runId: entry.runId ?? null,
            sessionId: entry.sessionId ?? null,
            replyId: entry.replyId ?? null,
            correlationId:
              entry.correlationId ?? (entry.runId === undefined ? null : `compile-${entry.runId}`),
            promptTokens: entry.promptTokens ?? null,
            completionTokens: null,
            costUsd: entry.costUsd.toFixed(6),
          });
        }),
    } satisfies CostLedgerShape;
  }),
);
