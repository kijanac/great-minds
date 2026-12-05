import { randomBytes, randomUUID } from "node:crypto";

import {
  replies,
  sessions,
  users,
  vaultMemberships,
  vaults,
  type DatabaseHandle,
} from "@great-minds/database";
import { testDb } from "./test-db.ts";
import { CreateReplyRequest, Email, type SessionId, Uuid } from "@great-minds/domain";
import { and, eq } from "drizzle-orm";
import { Effect, Schema, type Scope } from "effect";

import type { ClockService } from "../../src/platform/clock.ts";
import { makeReplyAdmission } from "../../src/conversations/history/admission.ts";
import {
  makeReplySettlement,
  type ReplySettlementResult,
} from "../../src/conversations/history/settlement.ts";
import { makeHistoryStore, type HistoryStoreShape } from "../../src/conversations/history/store.ts";
import { openLocalConditionalObjectStore } from "../../src/platform/storage/local-conditional-object-store.ts";
import { VaultAccessService, VaultAccessServiceLive } from "../../src/vaults/vault-access.ts";
import { completion, timestamp } from "./conversation-history.ts";
import { temporaryDirectory } from "./history-storage.ts";
import { runHistoryDatabase } from "./reply-history-database.ts";

export const command = (overrides: Partial<CreateReplyRequest> = {}): CreateReplyRequest =>
  Schema.decodeUnknownSync(CreateReplyRequest)({
    reply_id: randomUUID(),
    exchange_id: randomUUID(),
    question: "A durable question. é 漢字",
    session: { kind: "new", idempotency_key: randomUUID() },
    ...overrides,
  });

const setup = Effect.gen(function* () {
  const files = yield* testDb;
  const db = files.account;
  const access = yield* VaultAccessService;
  const directory = yield* temporaryDirectory;
  const objects = yield* openLocalConditionalObjectStore(directory);
  const histories = makeHistoryStore(objects);
  const userId = Uuid.make(randomUUID());
  const memberId = Uuid.make(randomUUID());
  const outsiderId = Uuid.make(randomUUID());
  const vaultId = Uuid.make(randomUUID());
  let now = new Date(timestamp);
  const clock = {
    now: Effect.sync(() => new Date(now.getTime())),
  } satisfies ClockService["Service"];
  const random = { bytes: (size: number) => Effect.sync(() => new Uint8Array(randomBytes(size))) };

  yield* Effect.acquireRelease(
    Effect.gen(function* () {
      yield* db.write((tx) =>
        tx.insert(users).values(
          [userId, memberId, outsiderId].map((id) => ({
            id,
            email: Email.make(`${id}@reply-history.test`),
          })),
        ),
      );
      yield* files.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .insert(vaults)
            .values({ id: vaultId, ownerId: userId, name: "Reply admission test" });
          yield* tx.insert(vaultMemberships).values([
            { id: Uuid.make(randomUUID()), userId, role: "EDITOR" },
            { id: Uuid.make(randomUUID()), userId: memberId, role: "EDITOR" },
          ]);
        }),
      );
    }),
    () =>
      db.transaction((tx) =>
        Effect.gen(function* () {
          for (const id of [userId, memberId, outsiderId])
            yield* tx.delete(users).where(eq(users.id, id));
        }),
      ),
  );
  const coordinator = (
    options: { db?: DatabaseHandle; histories?: HistoryStoreShape; configured?: boolean } = {},
  ) => {
    const admission = makeReplyAdmission(
      options.db ?? db,
      options.histories ?? histories,
      clock,
      random,
      options.configured === false ? "OPENROUTER_API_KEY" : undefined,
    );
    return {
      admit: admission.admit,
      reserve: (user: Uuid, vault: Uuid, input: CreateReplyRequest) =>
        Effect.flatMap(access.requireMember(user, vault), (grant) =>
          admission.reserve(grant, input),
        ),
      accept: (user: Uuid, vault: Uuid, input: CreateReplyRequest) =>
        Effect.flatMap(access.requireMember(user, vault), (grant) =>
          admission.accept(grant, input),
        ),
      retry: (user: Uuid, vault: Uuid, previousReplyId: Uuid, nextReplyId: Uuid) =>
        Effect.flatMap(access.requireMember(user, vault), (grant) =>
          admission.retry(grant, previousReplyId, nextReplyId),
        ),
    };
  };
  const address = (sessionId: SessionId) => ({ user_id: userId, session_id: sessionId });
  const key = (sessionId: SessionId) => `users/${userId}/conversations/${sessionId}.jsonl`;
  const finalize = (replyId: Uuid, result: ReplySettlementResult = completion()) =>
    Effect.gen(function* () {
      const finalizer = makeReplySettlement(db, histories, clock);
      yield* finalizer.begin(replyId, result);
      yield* finalizer.publish(replyId);
    });

  return {
    db,
    files,
    directory,
    objects,
    histories,
    clock,
    userId,
    memberId,
    outsiderId,
    vaultId,
    coordinator,
    admission: coordinator(),
    address,
    key,
    finalize,
    updateReply: (replyId: Uuid, values: Partial<typeof replies.$inferInsert>) =>
      db.write((client) => client.update(replies).set(values).where(eq(replies.id, replyId))),
    updateSession: (sessionId: SessionId, values: Partial<typeof sessions.$inferInsert>) =>
      db.write((client) =>
        client
          .update(sessions)
          .set(values)
          .where(and(eq(sessions.id, sessionId), eq(sessions.vaultId, vaultId))),
      ),
    setTime: (value: Date) => {
      now = value;
    },
    reply: (replyId: Uuid) =>
      db
        .query((client) => client.select().from(replies).where(eq(replies.id, replyId)))
        .pipe(Effect.map((rows) => rows[0])),
    session: (sessionId: SessionId) =>
      db
        .query((client) =>
          client
            .select()
            .from(sessions)
            .where(and(eq(sessions.id, sessionId), eq(sessions.vaultId, vaultId))),
        )
        .pipe(Effect.map((rows) => rows[0])),
    allReplies: () =>
      db.query((client) => client.select().from(replies).where(eq(replies.vaultId, vaultId))),
    allSessions: () =>
      db.query((client) => client.select().from(sessions).where(eq(sessions.vaultId, vaultId))),
  };
});

export type ReplyAdmissionFixture = Effect.Success<typeof setup>;

export const withAdmission = <Value, Error>(
  use: (fixture: ReplyAdmissionFixture) => Effect.Effect<Value, Error, Scope.Scope>,
) =>
  runHistoryDatabase(
    Effect.gen(function* () {
      return yield* use(yield* setup.pipe(Effect.provide(VaultAccessServiceLive)));
    }),
  );
