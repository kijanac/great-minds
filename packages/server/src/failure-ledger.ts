import {
  compileCacheEntries,
  type VaultDatabase,
  type DrizzleClient,
  type TransactionClient,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { and, eq, sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

export const SET_ASIDE_AFTER = 3;

export const SET_ASIDE_MESSAGE = `set aside after ${SET_ASIDE_AFTER} failed attempts; retried when their input changes`;

const FailureRecord = Schema.Struct({
  attempts: Schema.Number,
  reason: Schema.String,
  message: Schema.String,
});

export type Failures = { readonly failed: string[]; readonly setAside: string[] };

export const noFailures = (): Failures => ({ failed: [], setAside: [] });

export const sortedFailures = (failures: Failures): Failures => ({
  failed: failures.failed.toSorted(),
  setAside: failures.setAside.toSorted(),
});

export const failedAttempts = (db: VaultDatabase, vaultId: Uuid, phase: string, key: string) =>
  db
    .query((d) =>
      d
        .select({ value: compileCacheEntries.value })
        .from(compileCacheEntries)
        .where(
          and(
            eq(compileCacheEntries.vaultId, vaultId),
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
  client: DrizzleClient | TransactionClient,
  vaultId: Uuid,
  phase: string,
  key: string,
  failure: { readonly reason: string; readonly message: string },
) =>
  client
    .insert(compileCacheEntries)
    .values({
      vaultId,
      phase: `failed:${phase}`,
      cacheKey: key,
      value: { attempts: 1, reason: failure.reason, message: failure.message },
    })
    .onConflictDoUpdate({
      target: [
        compileCacheEntries.vaultId,
        compileCacheEntries.phase,
        compileCacheEntries.cacheKey,
      ],
      set: {
        value: sql`json_object('attempts', coalesce(${compileCacheEntries.value} ->> 'attempts', 0) + 1, 'reason', ${failure.reason}, 'message', ${failure.message})`,
      },
    })
    .pipe(Effect.asVoid);
