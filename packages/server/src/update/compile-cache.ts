import {
  compileCacheEntries,
  type DrizzleClient,
  type TransactionClient,
  type VaultDatabase,
} from "@great-minds/database";
import { and, eq, sql } from "drizzle-orm";
import { Effect, Exit, Request, RequestResolver, Schema } from "effect";

type Writer = DrizzleClient | TransactionClient;

const FailureRecord = Schema.Struct({
  attempts: Schema.Number,
  reason: Schema.String,
  message: Schema.String,
});

export const saveCacheEntry = (client: Writer, entry: typeof compileCacheEntries.$inferInsert) =>
  client.insert(compileCacheEntries).values(entry).onConflictDoNothing().pipe(Effect.asVoid);

class CachedValue extends Request.TaggedClass("CachedValue")<
  { readonly phase: string; readonly key: string },
  unknown
> {}

export const makeCacheReader = (db: VaultDatabase) => {
  const resolver = RequestResolver.makeGrouped<CachedValue, string>({
    key: (entry) => entry.request.phase,
    resolver: (entries, phase) =>
      Effect.gen(function* () {
        const keys = JSON.stringify(entries.map((entry) => entry.request.key));
        const rows = yield* db.query((d) =>
          d
            .select({ cacheKey: compileCacheEntries.cacheKey, value: compileCacheEntries.value })
            .from(compileCacheEntries)
            .where(
              and(
                eq(compileCacheEntries.phase, phase),
                sql`${compileCacheEntries.cacheKey} in (select value from json_each(${keys}))`,
              ),
            ),
        );
        const found = new Map(rows.map((row) => [row.cacheKey, row.value]));
        for (const entry of entries)
          entry.completeUnsafe(Exit.succeed(found.get(entry.request.key)));
      }),
  });
  const read = <A, I>(phase: string, key: string, codec: Schema.Codec<A, I>) =>
    Effect.request(new CachedValue({ phase, key }), resolver).pipe(
      Effect.flatMap((value) =>
        value === undefined
          ? Effect.succeed(undefined)
          : Schema.decodeUnknownEffect(codec)(value).pipe(Effect.orDie),
      ),
    );
  return {
    read,
    failedAttempts: (phase: string, key: string) =>
      Effect.map(read(`failed:${phase}`, key, FailureRecord), (record) => record?.attempts ?? 0),
  };
};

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
