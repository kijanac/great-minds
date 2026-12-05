import type { SessionId, Uuid } from "@great-minds/domain";
import { Context, Effect, Layer, Result } from "effect";

import type {
  ConditionalObjectStore,
  ObjectVersionConflict,
  StorageBackendError,
} from "../../platform/storage/object-store.ts";
import { StorageBackend } from "../../platform/storage.ts";
import type { HistoryWrite } from "./schema.ts";
import {
  type ConversationHistory,
  type HistoryConflict,
  HistoryInvalid,
  type HistoryRevision,
  parseHistory,
  planHistoryAppend,
  verifyHistoryReceipt,
} from "./history.ts";

export type HistoryAddress = {
  readonly user_id: Uuid;
  readonly session_id: SessionId;
};

export type HistoryFile = {
  readonly history: ConversationHistory;
  readonly version: string;
};

export type HistoryCommitError =
  | HistoryInvalid
  | HistoryConflict
  | ObjectVersionConflict
  | StorageBackendError;

export interface HistoryStoreShape {
  readonly read: (
    address: HistoryAddress,
    receipt: HistoryRevision,
  ) => Effect.Effect<HistoryFile, HistoryInvalid | StorageBackendError>;
  readonly commit: (
    address: HistoryAddress,
    writes: readonly HistoryWrite[],
    receipt?: HistoryRevision,
  ) => Effect.Effect<
    {
      readonly history: ConversationHistory;
      readonly written: boolean;
    },
    HistoryCommitError
  >;
}

export class HistoryStore extends Context.Service<HistoryStore, HistoryStoreShape>()(
  "@great-minds/server/HistoryStore",
) {}

export const historyPath = (sessionId: SessionId) => `conversations/${sessionId}.jsonl`;

const objectKey = (address: HistoryAddress) =>
  `users/${address.user_id}/${historyPath(address.session_id)}`;

export const makeHistoryStore = (objects: ConditionalObjectStore): HistoryStoreShape => {
  const load = (address: HistoryAddress) =>
    Effect.gen(function* () {
      const object = yield* objects
        .getVersioned(objectKey(address))
        .pipe(Effect.catchTag("ObjectMissing", () => Effect.succeed(null)));
      if (object === null) return null;
      const parsed = parseHistory(address.session_id, object.bytes);
      if (Result.isFailure(parsed)) return yield* parsed.failure;
      return { history: parsed.success, version: object.version };
    });

  const read = (address: HistoryAddress, receipt: HistoryRevision) =>
    Effect.gen(function* () {
      const file = yield* load(address);
      if (file === null) {
        return yield* new HistoryInvalid({
          session_id: address.session_id,
          line: null,
          reason: "history_receipt",
        });
      }
      const checked = verifyHistoryReceipt(file.history, receipt);
      if (Result.isFailure(checked)) return yield* checked.failure;
      return file;
    });

  const observe = (address: HistoryAddress, receipt: HistoryRevision | undefined) =>
    receipt === undefined ? load(address) : read(address, receipt);

  const commit = (
    address: HistoryAddress,
    writes: readonly HistoryWrite[],
    receipt?: HistoryRevision,
  ) =>
    Effect.gen(function* () {
      const current = yield* observe(address, receipt);
      const planned = planHistoryAppend(address.session_id, current?.history ?? null, writes);
      if (Result.isFailure(planned)) return yield* planned.failure;
      const { history, changed } = planned.success;
      if (!changed) return { history, written: false };
      return yield* objects
        .putIfVersion(
          objectKey(address),
          current?.version ?? null,
          new TextEncoder().encode(history.jsonl),
        )
        .pipe(
          Effect.as({ history, written: true }),
          Effect.catchTag("ObjectVersionConflict", (conflict) =>
            Effect.gen(function* () {
              const latest = yield* observe(address, receipt);
              if (latest !== null) {
                const replay = planHistoryAppend(address.session_id, latest.history, writes);
                if (Result.isSuccess(replay) && !replay.success.changed)
                  return { history: latest.history, written: false };
              }
              return yield* conflict;
            }),
          ),
        );
    });

  return { read, commit } satisfies HistoryStoreShape;
};

export const HistoryStoreLive = Layer.effect(
  HistoryStore,
  Effect.map(StorageBackend, (backend) => makeHistoryStore(backend.objects)),
);
