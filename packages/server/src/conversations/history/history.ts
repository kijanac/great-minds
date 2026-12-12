import { isDeepStrictEqual } from "node:util";

import type { FileFingerprint, SessionId, Uuid } from "@great-minds/domain";
import { Data, Result, Schema } from "effect";

import { rawFileHash } from "../../platform/crypto.ts";
import {
  type HistoryAttempt,
  type HistoryHeader,
  HistoryRecord,
  type HistorySettlement,
  type HistoryWrite,
} from "./schema.ts";

export class HistoryInvalid extends Data.TaggedError("HistoryInvalid")<{
  readonly session_id: SessionId;
  readonly line: number | null;
  readonly reason:
    | "invalid_utf8"
    | "missing_newline"
    | "empty_history"
    | "blank_line"
    | "invalid_json"
    | "unsupported_format"
    | "invalid_record"
    | "sequence"
    | "header"
    | "duplicate_record"
    | "missing_attempt"
    | "attempt_predecessor"
    | "context_parent"
    | "origin"
    | "history_receipt";
}> {
  override readonly message =
    this.line === null ? this.reason : `${this.reason} at line ${this.line}`;
}

export class HistoryConflict extends Data.TaggedError("HistoryConflict")<{
  readonly session_id: SessionId;
  readonly record: string;
}> {
  override readonly message = `${this.record} is already recorded with different content`;
}

export type HistoryRevision = {
  readonly last_seq: number;
  readonly sha256: FileFingerprint;
};

export type SettledOrPendingAttempt = {
  readonly accepted: HistoryAttempt;
  readonly settlement: HistorySettlement | null;
};

export type HistoryTurn = {
  readonly exchange_id: Uuid;
  readonly attempts: readonly SettledOrPendingAttempt[];
  readonly latest: SettledOrPendingAttempt;
};

export const hasUsableAnswer = (
  attempt: SettledOrPendingAttempt | undefined,
): attempt is SettledOrPendingAttempt & { readonly settlement: HistorySettlement } =>
  attempt !== undefined &&
  attempt.settlement !== null &&
  attempt.settlement.outcome.status !== "failed";

const parsedHistory: unique symbol = Symbol("ParsedConversationHistory");

export type ConversationHistory = {
  readonly [parsedHistory]: true;
  readonly header: HistoryHeader;
  readonly records: readonly HistoryRecord[];
  readonly turns: readonly HistoryTurn[];
  readonly revision: HistoryRevision;
  readonly bytes: Uint8Array;
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();
const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const decodeRecord = Schema.decodeUnknownResult(HistoryRecord, { onExcessProperty: "error" });
const encodeRecord = Schema.encodeSync(HistoryRecord, { onExcessProperty: "error" });
const decodeFormat = Schema.decodeUnknownResult(
  Schema.Struct({
    type: Schema.Literal("conversation"),
    format: Schema.Literal("great-minds/conversation"),
    version: Schema.Literal(1),
  }),
);

const recordKey = (record: HistoryWrite) =>
  record.type === "conversation"
    ? `conversation:${record.session_id}`
    : `${record.type}:${record.reply_id}`;

const withoutSequence = ({ seq: _seq, ...write }: HistoryRecord): HistoryWrite => write;

const reduceRecords = (
  sessionId: SessionId,
  records: readonly HistoryRecord[],
  bytes: Uint8Array,
): Result.Result<ConversationHistory, HistoryInvalid> => {
  const invalid = (reason: HistoryInvalid["reason"], line: number | null) =>
    Result.fail(new HistoryInvalid({ session_id: sessionId, line, reason }));
  const header = records[0];
  if (header?.type !== "conversation" || header.session_id !== sessionId)
    return invalid("header", 1);
  if (
    (header.origin?.kind !== "answer" && header.anchor_reply_id !== null) ||
    (header.origin?.kind === "answer" && header.origin.session_id === sessionId) ||
    header.context?.session_id === sessionId
  )
    return invalid("origin", 1);

  const identities = new Set<string>();
  const attempts = new Map<
    Uuid,
    { accepted: HistoryAttempt; settlement: HistorySettlement | null }
  >();
  const turns = new Map<
    Uuid,
    { exchange_id: Uuid; attempts: SettledOrPendingAttempt[]; latest: SettledOrPendingAttempt }
  >();
  for (const [index, record] of records.entries()) {
    const line = index + 1;
    if (record.seq !== line) return invalid("sequence", line);
    const identity = recordKey(record);
    if (identities.has(identity)) return invalid("duplicate_record", line);
    identities.add(identity);
    if (record.type === "conversation") {
      if (index !== 0) return invalid("header", line);
      continue;
    }
    if (record.type === "attempt") {
      const turn = turns.get(record.exchange_id);
      const previous = turn?.latest.accepted;
      if (
        record.previous_attempt_id !== (previous?.reply_id ?? null) ||
        (previous !== undefined && previous.parent_reply_id !== record.parent_reply_id)
      )
        return invalid("attempt_predecessor", line);
      if (record.parent_reply_id !== null && !hasUsableAnswer(attempts.get(record.parent_reply_id)))
        return invalid("context_parent", line);
      const attempt = { accepted: record, settlement: null };
      attempts.set(record.reply_id, attempt);
      if (turn === undefined) {
        turns.set(record.exchange_id, {
          exchange_id: record.exchange_id,
          attempts: [attempt],
          latest: attempt,
        });
      } else {
        turn.attempts.push(attempt);
        turn.latest = attempt;
      }
      continue;
    }
    const attempt = attempts.get(record.reply_id);
    if (attempt === undefined) return invalid("missing_attempt", line);
    attempt.settlement = record;
  }
  if (attempts.size === 0) return invalid("empty_history", null);
  return Result.succeed({
    [parsedHistory]: true as const,
    header,
    records,
    turns: [...turns.values()],
    revision: { last_seq: records.length, sha256: rawFileHash(bytes) },
    bytes,
  });
};

export const parseHistory = (
  sessionId: SessionId,
  bytes: Uint8Array,
): Result.Result<ConversationHistory, HistoryInvalid> => {
  const invalid = (reason: HistoryInvalid["reason"], line: number | null) =>
    Result.fail(new HistoryInvalid({ session_id: sessionId, line, reason }));
  const decoded = Result.try(() => decoder.decode(bytes));
  if (Result.isFailure(decoded)) return invalid("invalid_utf8", null);
  const text = decoded.success;
  if (text.length === 0) return invalid("empty_history", null);
  if (!text.endsWith("\n")) return invalid("missing_newline", null);
  const records: HistoryRecord[] = [];
  for (const [index, line] of text.slice(0, -1).split("\n").entries()) {
    if (line.trim().length === 0) return invalid("blank_line", index + 1);
    const value = decodeJson(line);
    if (Result.isFailure(value)) return invalid("invalid_json", index + 1);
    if (index === 0 && Result.isFailure(decodeFormat(value.success)))
      return invalid("unsupported_format", 1);
    const record = decodeRecord(value.success);
    if (Result.isFailure(record)) return invalid("invalid_record", index + 1);
    records.push(record.success);
  }
  return reduceRecords(sessionId, records, bytes);
};

export const planHistoryAppend = (
  sessionId: SessionId,
  current: ConversationHistory | null,
  writes: readonly HistoryWrite[],
): Result.Result<
  {
    readonly history: ConversationHistory;
    readonly changed: boolean;
  },
  HistoryInvalid | HistoryConflict
> => {
  if (current !== null && current.header.session_id !== sessionId) {
    return Result.fail(new HistoryInvalid({ session_id: sessionId, reason: "header", line: 1 }));
  }
  const records = [...(current?.records ?? [])];
  const identities = new Map(records.map((record) => [recordKey(record), withoutSequence(record)]));
  let appended = "";
  for (const write of writes) {
    const key = recordKey(write);
    const previous = identities.get(key);
    if (previous !== undefined) {
      if (!isDeepStrictEqual(previous, write)) {
        return Result.fail(new HistoryConflict({ session_id: sessionId, record: key }));
      }
      continue;
    }
    const record: HistoryRecord =
      write.type === "conversation" ? { ...write, seq: 1 } : { ...write, seq: records.length + 1 };
    records.push(record);
    identities.set(key, write);
    appended += `${JSON.stringify(encodeRecord(record))}\n`;
  }
  if (current !== null && records.length === current.records.length) {
    return Result.succeed({ history: current, changed: false });
  }
  const tail = encoder.encode(appended);
  const bytes = new Uint8Array((current?.bytes.length ?? 0) + tail.length);
  bytes.set(current?.bytes ?? new Uint8Array());
  bytes.set(tail, current?.bytes.length ?? 0);
  return Result.map(reduceRecords(sessionId, records, bytes), (history) => ({
    history,
    changed: true,
  }));
};

const newline = 0x0a;

const lineEnd = (bytes: Uint8Array, lines: number) => {
  let end = 0;
  for (let line = 0; line < lines; line += 1) end = bytes.indexOf(newline, end) + 1;
  return end;
};

export const verifyHistoryReceipt = (
  history: ConversationHistory,
  receipt: HistoryRevision,
): Result.Result<void, HistoryInvalid> => {
  if (
    receipt.last_seq > history.revision.last_seq ||
    (receipt.last_seq === history.revision.last_seq
      ? history.revision.sha256
      : rawFileHash(history.bytes.subarray(0, lineEnd(history.bytes, receipt.last_seq)))) !==
      receipt.sha256
  ) {
    return Result.fail(
      new HistoryInvalid({
        session_id: history.header.session_id,
        line: null,
        reason: "history_receipt",
      }),
    );
  }
  return Result.succeed(undefined);
};
