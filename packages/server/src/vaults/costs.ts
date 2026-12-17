import {
  AccountDatabase,
  llmCostEvents,
  replies,
  sessions,
  users,
  VaultFiles,
} from "@great-minds/database";
import {
  Forbidden,
  type CostAggregate,
  type CostQuery,
  sessionLabel,
  type Usage,
  type UsageQuery,
  type Uuid,
} from "@great-minds/domain";
import { and, desc, eq, gte, lt, lte, isNull, sql, type SQL } from "drizzle-orm";
import { Context, DateTime, Effect, Layer } from "effect";
import { userMemberships } from "./vaults.ts";

import { type MemberGrant } from "./vault-access.ts";

type CostsServiceShape = {
  readonly usage: (userId: Uuid, query: UsageQuery) => Effect.Effect<Usage>;
  readonly forUser: (userId: Uuid, query: CostQuery) => Effect.Effect<CostAggregate>;
  readonly forVault: (
    grant: MemberGrant,
    query: CostQuery,
  ) => Effect.Effect<CostAggregate, Forbidden>;
};

export class CostsService extends Context.Service<CostsService, CostsServiceShape>()(
  "@great-minds/server/CostsService",
) {}

const sums = {
  totalUsd: sql<string>`printf('%.6f', coalesce(sum(${llmCostEvents.costUsd}), 0))`,
  eventCount: sql<number>`count(${llmCostEvents.id})`,
};

export const CostsServiceLive = Layer.effect(
  CostsService,
  Effect.gen(function* () {
    const db = yield* AccountDatabase;
    const files = yield* VaultFiles;

    const aggregate = (scope: SQL, query: CostQuery) =>
      Effect.gen(function* () {
        const conditions: SQL[] = [scope];
        if (query.since !== undefined) conditions.push(gte(llmCostEvents.createdAt, query.since));
        if (query.until !== undefined) conditions.push(lte(llmCostEvents.createdAt, query.until));
        const where = and(...conditions);
        const totals = yield* db.query((d) =>
          d
            .select({
              ...sums,
            })
            .from(llmCostEvents)
            .where(where),
        );
        const byVault = yield* db.query((d) =>
          d
            .select({
              key: sql<string>`coalesce(${llmCostEvents.vaultId}, '(no-vault)')`,
              ...sums,
            })
            .from(llmCostEvents)
            .where(where)
            .groupBy(llmCostEvents.vaultId)
            .orderBy(desc(sql`sum(${llmCostEvents.costUsd})`)),
        );
        const byEventType = yield* db.query((d) =>
          d
            .select({
              key: llmCostEvents.eventType,
              ...sums,
            })
            .from(llmCostEvents)
            .where(where)
            .groupBy(llmCostEvents.eventType)
            .orderBy(desc(sql`sum(${llmCostEvents.costUsd})`)),
        );
        const total = totals[0];
        if (total === undefined)
          return yield* Effect.die(new Error("cost aggregate returned no total row"));
        return {
          total_usd: total.totalUsd,
          event_count: total.eventCount,
          by_vault: byVault.map((row) => ({
            key: row.key,
            total_usd: row.totalUsd,
            event_count: row.eventCount,
          })),
          by_event_type: byEventType.map((row) => ({
            key: row.key,
            total_usd: row.totalUsd,
            event_count: row.eventCount,
          })),
        } satisfies CostAggregate;
      });

    return {
      usage: (userId, { month, scope }) =>
        Effect.gen(function* () {
          const now = yield* DateTime.nowAsDate;
          const start = new Date(`${month}-01T00:00:00.000Z`);
          const at = (delta: number, day = 1) =>
            new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + delta, day));
          const current = now.toISOString().slice(0, 7) === month;
          const days = current ? now.getUTCDate() : at(1, 0).getUTCDate();
          const previousDays = Math.min(at(0, 0).getUTCDate(), current ? days : Infinity);
          const e = llmCostEvents;
          const owner = scope === "personal" ? eq(e.userId, userId) : undefined;
          const window = and(owner, gte(e.createdAt, start), lt(e.createdAt, at(0, days + 1)));
          const micros = sql<number>`coalesce(sum(cast(round(${e.costUsd} * 1000000) as integer)), 0)`;
          const day = sql<number>`cast(substr(${e.createdAt}, 9, 2) as integer)`;
          const activity = sql<string>`case when ${e.eventType} = 'query.embed' and ${e.phase} = 'embed:ask' then 'query.search' else ${e.eventType} end`;
          const [previous] = yield* db.query((d) =>
            d
              .select({ micros })
              .from(e)
              .where(
                and(owner, gte(e.createdAt, at(-1)), lt(e.createdAt, at(-1, previousDays + 1))),
              ),
          );
          const memberships = yield* userMemberships(files, userId);
          const names = new Map(memberships.map((v) => [v.id, v.name]));
          const rows = yield* db.query((d) =>
            d
              .select({ day, activity, micros, vaultId: e.vaultId, run: e.runId, phase: e.phase })
              .from(e)
              .where(window)
              .groupBy(day, activity, e.vaultId, e.runId, e.phase),
          );
          const people =
            scope === "personal"
              ? []
              : yield* db.query((d) =>
                  d
                    .select({ day, activity, micros, person: users.email })
                    .from(e)
                    .leftJoin(users, and(eq(users.id, e.userId), isNull(users.deletedAt)))
                    .where(window)
                    .groupBy(day, activity, users.email),
                );
          const model = sql<
            string | null
          >`case when ${activity} = 'query.stream' and ${e.phase} is not 'reply' then null else ${e.model} end`;
          const models =
            scope === "admin"
              ? yield* db.query((d) =>
                  d
                    .select({ day, activity, micros, model })
                    .from(e)
                    .where(window)
                    .groupBy(day, activity, model),
                )
              : [];
          const linked =
            scope === "personal"
              ? yield* db.query((d) =>
                  d
                    .select({
                      day,
                      activity,
                      micros,
                      vaultId: sessions.vaultId,
                      session_id: sessions.id,
                      title: sessions.title,
                      query: sessions.query,
                    })
                    .from(e)
                    .leftJoin(
                      replies,
                      and(
                        eq(e.replyId, replies.id),
                        eq(replies.userId, userId),
                        eq(e.vaultId, replies.vaultId),
                      ),
                    )
                    .innerJoin(
                      sessions,
                      and(
                        eq(sessions.id, sql`coalesce(${replies.sessionId}, ${e.sessionId})`),
                        eq(sessions.userId, userId),
                        eq(e.vaultId, sessions.vaultId),
                      ),
                    )
                    .where(window)
                    .groupBy(day, sessions.id, activity, replies.id)
                    .orderBy(day, sql`min(${e.createdAt})`, replies.id),
                )
              : [];
          const entries = rows.map(({ vaultId, run, ...row }) => {
            const vault = vaultId && names.get(vaultId);
            return {
              ...row,
              vault: vault ?? null,
              run: vault && row.activity === "compile" ? run : null,
            };
          });
          return {
            days,
            previous_days: previousDays,
            previous_micros: previous?.micros ?? 0,
            entries,
            people,
            models,
            conversations: linked
              .filter((r) => names.has(r.vaultId))
              .map((row) => ({
                day: row.day,
                activity: row.activity,
                micros: row.micros,
                session_id: row.session_id,
                title: sessionLabel(row),
              })),
          };
        }),
      forUser: (userId, query) => aggregate(eq(llmCostEvents.userId, userId), query),
      forVault: ({ vaultId }, query) =>
        Effect.gen(function* () {
          return yield* aggregate(eq(llmCostEvents.vaultId, vaultId), query);
        }),
    } satisfies CostsServiceShape;
  }),
);
