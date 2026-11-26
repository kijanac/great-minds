import { Database, replies, sessions } from "@great-minds/database";
import type { SessionId, Uuid } from "@great-minds/domain";
import { asc, inArray, sql } from "drizzle-orm";
import { Data, Effect, Result } from "effect";

import { parseHistory, verifyHistoryReceipt } from "../../src/conversation-history/history.ts";
import { sessionReceipt } from "../../src/conversation-history/rows.ts";
import { rawFileHash } from "../../src/crypto.ts";
import type { ConditionalObjectStore, ObjectStore } from "../../src/storage/object-store.ts";

type Objects = ObjectStore & ConditionalObjectStore;
type SessionRow = typeof sessions.$inferSelect;

export const oldKey = (vaultId: Uuid, sessionId: SessionId) =>
  `vaults/${vaultId}/sessions/${sessionId}.jsonl`;
export const newKey = (userId: Uuid, sessionId: SessionId) =>
  `users/${userId}/conversations/${sessionId}.jsonl`;

type Step = {
  readonly session_id: SessionId;
  readonly from: string;
  readonly to: string;
  readonly sha256: string | null;
  readonly action: "move" | "finish" | "done" | "none";
};
type Blocker = { readonly subject: string; readonly reason: string };
export type MovePlan = {
  readonly steps: readonly Step[];
  readonly blockers: readonly Blocker[];
  readonly strays: readonly string[];
};

export class MoveRefused extends Data.TaggedError("MoveRefused")<{
  readonly blockers: readonly Blocker[];
}> {}

const read = (objects: Objects, key: string) =>
  objects.get(key).pipe(
    Effect.catchTag("ObjectMissing", () => Effect.succeed(null)),
    Effect.orDie,
  );

const fault = (row: SessionRow, bytes: Uint8Array) => {
  const receipt = sessionReceipt(row);
  if (receipt === undefined) return "a history file exists but the row has no receipt";
  const parsed = parseHistory(row.id, bytes);
  if (Result.isFailure(parsed)) return `the history does not parse (${parsed.failure.reason})`;
  if (parsed.success.header.author_id !== row.userId) return "the history names another author";
  return Result.isFailure(verifyHistoryReceipt(parsed.success, receipt))
    ? "the history does not match its receipt"
    : undefined;
};

export const planMove = (objects: Objects) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const rows = yield* db.query((d) => d.select().from(sessions).orderBy(asc(sessions.id)));
    const [inFlight] = yield* db.query((d) =>
      d
        .select({ total: sql<number>`count(*)::int` })
        .from(replies)
        .where(inArray(replies.status, ["admitting", "running", "settling"])),
    );
    const steps: Step[] = [];
    const blockers: Blocker[] = [];
    if ((inFlight?.total ?? 0) > 0)
      blockers.push({ subject: "replies", reason: `${inFlight?.total} replies are in flight` });
    for (const row of rows) {
      const from = oldKey(row.vaultId, row.id);
      const to = newKey(row.userId, row.id);
      const [before, after] = yield* Effect.all([read(objects, from), read(objects, to)]);
      const block = (reason: string) => blockers.push({ subject: row.id, reason });
      const step = (action: Step["action"], bytes: Uint8Array | null) =>
        steps.push({
          session_id: row.id,
          from,
          to,
          action,
          sha256: bytes === null ? null : rawFileHash(bytes),
        });
      const broken =
        (before === null ? undefined : fault(row, before)) ??
        (after === null ? undefined : fault(row, after));
      if (broken !== undefined) block(broken);
      else if (before === null && after === null)
        if (sessionReceipt(row) === undefined) step("none", null);
        else block("the acknowledged history is missing");
      else if (before === null) step("done", after);
      else if (after === null) step("move", before);
      else if (rawFileHash(before) === rawFileHash(after)) step("finish", before);
      else block("both locations hold different histories");
    }
    const planned = new Set(steps.map((step) => step.from));
    const listed = yield* objects.list("vaults/", true).pipe(Effect.orDie);
    return {
      steps,
      blockers,
      strays: listed
        .map((entry) => entry.key)
        .filter(
          (key) =>
            /^vaults\/[^/]+\/(?:sessions\/.+|operations\/replies\/.+\.json)$/.test(key) &&
            !planned.has(key),
        )
        .toSorted(),
    } satisfies MovePlan;
  });

export const applyMove = (objects: Objects) =>
  Effect.gen(function* () {
    const plan = yield* planMove(objects);
    if (plan.blockers.length > 0) return yield* new MoveRefused({ blockers: plan.blockers });
    const refuse = (step: Step, reason: string) =>
      new MoveRefused({ blockers: [{ subject: step.session_id, reason }] });
    let moved = 0;
    for (const step of plan.steps) {
      if (step.action !== "move" && step.action !== "finish") continue;
      const bytes = yield* read(objects, step.from);
      if (bytes === null || rawFileHash(bytes) !== step.sha256)
        return yield* refuse(step, "the history changed after it was planned");
      if (step.action === "move")
        yield* objects.putIfVersion(step.to, null, bytes).pipe(
          Effect.catchTag("ObjectVersionConflict", () =>
            Effect.fail(refuse(step, "the new location was written during the move")),
          ),
          Effect.catchTag("StorageBackendError", Effect.die),
        );
      const copied = yield* read(objects, step.to);
      if (copied === null || rawFileHash(copied) !== step.sha256)
        return yield* refuse(step, "the copy does not match the original");
      yield* objects.remove(step.from).pipe(Effect.orDie);
      moved += 1;
    }
    return { moved, strays: plan.strays };
  });
