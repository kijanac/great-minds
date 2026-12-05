import {
  compileCacheEntries,
  type DrizzleClient,
  type TransactionClient,
  type VaultDatabase,
} from "@great-minds/database";
import { and, eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

type Writer = DrizzleClient | TransactionClient;

const FailureRecord = Schema.Struct({
  attempts: Schema.Number,
  reason: Schema.String,
  message: Schema.String,
});

export const saveCacheEntry = (client: Writer, entry: typeof compileCacheEntries.$inferInsert) =>
  client.insert(compileCacheEntries).values(entry).onConflictDoNothing().pipe(Effect.asVoid);

export const failedAttempts = (db: VaultDatabase, phase: string, key: string) =>
  db
    .query((d) =>
      d
        .select({ value: compileCacheEntries.value })
        .from(compileCacheEntries)
        .where(
          and(
            eq(compileCacheEntries.phase, `failed:${phase}`),
            eq(compileCacheEntries.cacheKey, key),
          ),
        )
        .limit(1),
    )
    .pipe(
      Effect.flatMap(([row]) =>
        row === undefined
          ? Effect.succeed(0)
          : Schema.decodeUnknownEffect(FailureRecord)(row.value).pipe(
              Effect.map((record) => record.attempts),
              Effect.orDie,
            ),
      ),
    );

export const recordFailure = (
  client: Writer,
  phase: string,
  key: string,
  failure: { readonly reason: string; readonly message: string },
) =>
  client
    .insert(compileCacheEntries)
    .values({
      phase: `failed:${phase}`,
      cacheKey: key,
      value: { attempts: 1, reason: failure.reason, message: failure.message },
    })
    .onConflictDoUpdate({
      target: [compileCacheEntries.phase, compileCacheEntries.cacheKey],
      set: {
        value: sql`json_object('attempts', coalesce(${compileCacheEntries.value} ->> 'attempts', 0) + 1, 'reason', ${failure.reason}, 'message', ${failure.message})`,
      },
    })
    .pipe(Effect.asVoid);
