import { randomUUID } from "node:crypto";

import { Database, replies, sessions, users } from "@great-minds/database";
import { SessionId, Uuid } from "@great-minds/domain";
import { eq, inArray } from "drizzle-orm";
import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";

import { verifyHistoryReceipt } from "../../src/conversation-history/history.ts";
import { makeHistoryStore } from "../../src/conversation-history/store.ts";
import { openLocalConditionalObjectStore } from "../../src/storage/local-conditional-object-store.ts";
import { makeLocalObjectStore } from "../../src/storage/local-object-store.ts";
import { attempt, header, settlement } from "../../test/fixtures/conversation-history.ts";
import { temporaryDirectory } from "../../test/fixtures/history-storage.ts";
import { runHistoryDatabase } from "../../test/fixtures/reply-history-database.ts";
import { applyMove, newKey, oldKey, planMove } from "./move-histories.ts";

const scenario = Effect.gen(function* () {
  const db = yield* Database;
  const directory = yield* temporaryDirectory;
  const objects = {
    ...makeLocalObjectStore(directory),
    ...(yield* openLocalConditionalObjectStore(directory)),
  };
  const histories = makeHistoryStore(objects);
  const people = [Uuid.make(randomUUID()), Uuid.make(randomUUID())] as const;
  const vaults = [Uuid.make(randomUUID()), Uuid.make(randomUUID())] as const;
  yield* Effect.acquireRelease(
    db.query((d) => d.insert(users).values(people.map((id) => ({ id, email: `${id}@move.test` })))),
    () => db.query((d) => d.delete(users).where(inArray(users.id, [...people]))),
  );
  const conversation = (
    userId: Uuid,
    vaultId: Uuid,
    place: "old" | "new" | "both" | "nowhere" | "unsaved",
  ) =>
    Effect.gen(function* () {
      const id = SessionId.make(randomUUID());
      const from = oldKey(vaultId, id);
      const to = newKey(userId, id);
      const now = new Date();
      const row = { id, vaultId, userId, query: "A question", createdAt: now, updatedAt: now };
      if (place === "unsaved") {
        yield* db.query((d) => d.insert(sessions).values(row));
        return { id, from, to, bytes: new Uint8Array() };
      }
      const saved = yield* histories.commit({ user_id: userId, session_id: id }, [
        header({ session_id: id, author_id: userId }),
        attempt(),
        settlement(),
      ]);
      const bytes = yield* objects.get(to);
      if (place !== "new") yield* objects.put(from, bytes);
      if (place === "old") yield* objects.remove(to);
      if (place === "nowhere") {
        yield* objects.remove(from);
        yield* objects.remove(to);
      }
      yield* db.query((d) =>
        d.insert(sessions).values({
          ...row,
          historySeq: saved.history.revision.last_seq,
          historySha256: saved.history.revision.sha256,
        }),
      );
      return { id, from, to, bytes };
    });
  return { db, objects, histories, people, vaults, conversation };
});

describe("moving conversation histories under their owners", () => {
  it("moves every acknowledged history byte for byte, resumes a half-finished move, and refuses anything doubtful", () =>
    runHistoryDatabase(
      Effect.gen(function* () {
        const f = yield* scenario;
        const [alice, bob] = f.people;
        const [alpha, beta] = f.vaults;
        const plain = yield* f.conversation(alice, alpha, "old");
        const elsewhere = yield* f.conversation(alice, beta, "old");
        const other = yield* f.conversation(bob, alpha, "old");
        const interrupted = yield* f.conversation(bob, beta, "both");
        const already = yield* f.conversation(alice, alpha, "new");
        const unsaved = yield* f.conversation(bob, alpha, "unsaved");
        const stray = `vaults/${alpha}/sessions/${randomUUID()}.jsonl`;
        const checkpoint = `vaults/${beta}/operations/replies/${randomUUID()}.json`;
        yield* f.objects.put(stray, new TextEncoder().encode("left by an earlier failure\n"));
        yield* f.objects.put(checkpoint, new TextEncoder().encode("{}"));
        yield* f.objects.put(
          `vaults/${alpha}/raw/docs/kept.md`,
          new TextEncoder().encode("corpus"),
        );

        const actions = (plan: Effect.Success<ReturnType<typeof planMove>>) =>
          Object.fromEntries(plan.steps.map((step) => [step.session_id, step.action]));
        const first = yield* planMove(f.objects);
        expect(first.blockers).toEqual([]);
        expect(actions(first)).toEqual({
          [plain.id]: "move",
          [elsewhere.id]: "move",
          [other.id]: "move",
          [interrupted.id]: "finish",
          [already.id]: "done",
          [unsaved.id]: "none",
        });
        expect(first.strays).toEqual([checkpoint, stray].toSorted());
        expect(yield* f.objects.exists(plain.to)).toBe(false);

        expect(yield* applyMove(f.objects)).toEqual({ moved: 4, strays: first.strays });
        for (const moved of [plain, elsewhere, other, interrupted, already]) {
          expect(Buffer.from(yield* f.objects.get(moved.to)).equals(Buffer.from(moved.bytes))).toBe(
            true,
          );
          expect(yield* f.objects.exists(moved.from)).toBe(false);
        }
        const rows = yield* f.db.query((d) =>
          d
            .select()
            .from(sessions)
            .where(inArray(sessions.userId, [...f.people])),
        );
        for (const row of rows) {
          if (row.historySeq === null || row.historySha256 === null) continue;
          const receipt = { last_seq: row.historySeq, sha256: row.historySha256 };
          const file = yield* f.histories.read(
            { user_id: row.userId, session_id: row.id },
            receipt,
          );
          expect(Result.isSuccess(verifyHistoryReceipt(file.history, receipt))).toBe(true);
        }
        expect(yield* f.objects.exists(stray)).toBe(true);
        expect(yield* f.objects.exists(`vaults/${alpha}/raw/docs/kept.md`)).toBe(true);
        expect(yield* applyMove(f.objects)).toEqual({ moved: 0, strays: first.strays });

        const refusal = (reason: string) =>
          Effect.gen(function* () {
            const plan = yield* planMove(f.objects);
            expect(plan.blockers.map((blocker) => blocker.reason)).toEqual([reason]);
            expect((yield* Effect.flip(applyMove(f.objects)))._tag).toBe("MoveRefused");
          });
        const untouched = yield* f.conversation(alice, alpha, "old");
        const expectUntouched = Effect.gen(function* () {
          expect(yield* f.objects.exists(untouched.from)).toBe(true);
          expect(yield* f.objects.exists(untouched.to)).toBe(false);
        });
        const clear = (id: SessionId) =>
          f.db.query((d) => d.delete(sessions).where(eq(sessions.id, id)));

        const missing = yield* f.conversation(bob, alpha, "nowhere");
        yield* refusal("the acknowledged history is missing");
        yield* expectUntouched;
        yield* clear(missing.id);

        const damaged = yield* f.conversation(bob, alpha, "old");
        yield* f.objects.put(damaged.from, damaged.bytes.subarray(0, damaged.bytes.length - 9));
        yield* refusal("the history does not parse (missing_newline)");
        yield* expectUntouched;
        yield* clear(damaged.id);
        yield* f.objects.remove(damaged.from);

        const forkedId = SessionId.make(randomUUID());
        const forkedAddress = { user_id: bob, session_id: forkedId };
        const opened = yield* f.histories.commit(forkedAddress, [
          header({ session_id: forkedId, author_id: bob }),
          attempt(),
        ]);
        yield* f.objects.put(oldKey(beta, forkedId), yield* f.objects.get(newKey(bob, forkedId)));
        yield* f.histories.commit(forkedAddress, [settlement()]);
        const now = new Date();
        yield* f.db.query((d) =>
          d.insert(sessions).values({
            id: forkedId,
            vaultId: beta,
            userId: bob,
            query: "A question",
            createdAt: now,
            updatedAt: now,
            historySeq: opened.history.revision.last_seq,
            historySha256: opened.history.revision.sha256,
          }),
        );
        yield* refusal("both locations hold different histories");
        yield* expectUntouched;
        expect(yield* f.objects.exists(oldKey(beta, forkedId))).toBe(true);
        yield* clear(forkedId);
        yield* f.objects.remove(oldKey(beta, forkedId));
        yield* f.objects.remove(newKey(bob, forkedId));

        const wrongOwner = yield* f.conversation(alice, alpha, "old");
        yield* f.db.query((d) =>
          d.update(sessions).set({ userId: bob }).where(eq(sessions.id, wrongOwner.id)),
        );
        yield* refusal("the history names another author");
        yield* clear(wrongOwner.id);
        yield* f.objects.remove(wrongOwner.from);

        yield* f.db.query((d) =>
          d.insert(replies).values({
            id: Uuid.make(randomUUID()),
            vaultId: alpha,
            userId: alice,
            sessionId: untouched.id,
            status: "running",
            request: {},
          }),
        );
        yield* refusal("1 replies are in flight");
        yield* expectUntouched;
        yield* f.db.query((d) => d.delete(replies).where(eq(replies.sessionId, untouched.id)));

        expect((yield* applyMove(f.objects)).moved).toBe(1);
        expect(yield* f.objects.exists(untouched.to)).toBe(true);
      }),
    ));
});
