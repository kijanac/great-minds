import {
  CreateReplyRequest,
  SessionId,
  Uuid,
  type ReplySnapshot,
  type SessionDetail,
  type SessionExchange,
  type SessionOrigin,
  type SessionResponse,
} from "@great-minds/domain";
import { Effect, Schema, Stream } from "effect";
import { HttpClientError, HttpClientRequest } from "effect/http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createReply, retryReply, stopReply, streamReply } from "#lib/api/replies.ts";
import { Conversation, type ConversationOptions } from "#lib/conversation.svelte.ts";

vi.mock("$app/env", () => ({ browser: true }));
vi.mock("#lib/api/replies.ts", () => ({
  createReply: vi.fn(),
  retryReply: vi.fn(),
  stopReply: vi.fn(),
  streamReply: vi.fn(),
}));

const sessionId = SessionId.make("00000000-0000-4000-8000-000000000001");
const replyId = Uuid.make("00000000-0000-4000-8000-000000000002");
const nextReplyId = Uuid.make("00000000-0000-4000-8000-000000000003");
const exchangeId = Uuid.make("00000000-0000-4000-8000-000000000004");
const now = new Date("2026-09-17T12:00:00Z");
const passage = { quote: "quote", context: "A quote in context.", section: null, occurrence: 1 };
const origins: SessionOrigin[] = [
  {
    kind: "document",
    doc_path: "wiki/test.md",
    origin_scope: "vault",
    passage,
  },
  {
    kind: "document",
    doc_path: "raw/test.md",
    origin_scope: "personal",
    passage,
  },
  {
    kind: "answer",
    session_id: sessionId,
    exchange_id: exchangeId,
    passage,
  },
];
type Available = Extract<SessionDetail, { availability: "available" }>;
const saved = (
  origin: SessionOrigin,
  status: SessionExchange["status"] = "running",
  answer = "",
): Available => ({
  availability: "available",
  activity: status === "running" ? { reply_id: replyId, status } : null,
  session: {
    id: sessionId,
    query: "Canonical question",
    created_at: now,
    updated_at: now,
    user_id: exchangeId,
    origin,
    origin_title: null,
  },
  exchanges: [
    {
      exchange_id: exchangeId,
      reply_id: replyId,
      version: status === "running" ? 0 : null,
      query: "Replayed question",
      status,
      error: status === "failed" ? "Saved failure" : null,
      sources: [],
      answer,
      citations: [],
      ts: now,
    },
  ],
});
const sessionData = (
  detail: Available,
  overrides: Partial<SessionResponse> = {},
): SessionResponse => ({ ...detail, threads: [], ...overrides });
let nextVersion = 0;
const snapshot = (
  answer: string,
  status: ReplySnapshot["status"] = "completed",
  id = replyId,
  version = ++nextVersion,
): ReplySnapshot => ({
  reply_id: id,
  session_id: sessionId,
  status,
  answer,
  citations: [],
  sources: [],
  error: null,
  version,
  created_at: now,
  updated_at: now,
});
const threads: Conversation[] = [];
const vaultId = Uuid.make("00000000-0000-4000-8000-0000000000aa");
const make = (options: Omit<ConversationOptions, "vault"> = {}) => {
  const thread = new Conversation({ vault: () => vaultId, ...options });
  threads.push(thread);
  return thread;
};

const failure = (cause: unknown) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({
      request: HttpClientRequest.get("https://great-minds.invalid/fixture"),
      cause,
    }),
  });
const frames =
  (generate: (vault: Uuid, id: Uuid) => AsyncIterable<ReplySnapshot>) => (vault: Uuid, id: Uuid) =>
    Stream.fromAsyncIterable(generate(vault, id), failure);

beforeEach(() => {
  vi.resetAllMocks();
  nextVersion = 0;
  vi.mocked(createReply).mockImplementation((_vault, payload) =>
    Effect.sync(() => {
      Schema.encodeSync(CreateReplyRequest)(payload);
      return { session_id: sessionId, reply_id: payload.reply_id };
    }),
  );
  vi.mocked(retryReply).mockReturnValue(
    Effect.succeed({ session_id: sessionId, reply_id: nextReplyId }),
  );
  vi.mocked(stopReply).mockReturnValue(Effect.void);
  vi.mocked(streamReply).mockImplementation((_vault, id) =>
    Stream.make(snapshot("Completed answer", "completed", id)),
  );
});
afterEach(() => {
  for (const thread of threads.splice(0)) thread.destroy();
});

it.each(origins)(
  "replays unacknowledged inline creation with $kind origin and original IDs, then follows up",
  async (origin) => {
    vi.mocked(createReply).mockReturnValueOnce(Effect.fail(failure("connection lost")));
    const btw = make({ origin });
    expect(await btw.ask("First question", true)).toBe(false);
    expect(btw.submissionFailed).toBe(true);
    expect(btw.exchanges).toEqual([]);
    const first = vi.mocked(createReply).mock.calls[0][1];
    expect(first).toMatchObject({
      inline: true,
      session: { kind: "new", origin },
    });
    expect(first.origin_scope).toBe(origin.kind === "document" ? origin.origin_scope : "vault");
    expect(await btw.ask("First question", true)).toBe(true);
    await vi.waitFor(() => expect(btw.exchanges[0].answer).toBe("Completed answer"));
    expect(vi.mocked(createReply).mock.calls[1][1]).toEqual(first);
    expect(btw.sessionId).toBe(sessionId);
    expect(btw.draft).toBe(false);
    await btw.ask("Follow-up question");
    await vi.waitFor(() => expect(btw.exchanges[1].answer).toBe("Completed answer"));
    expect(vi.mocked(createReply).mock.calls[2][1]).toMatchObject({
      inline: false,
      session: { kind: "existing", id: sessionId },
    });
    expect(btw.passage).toEqual(origin.passage);
    expect(btw.title).toBe("First question");
  },
);

it("reconnects observation before allowing a confirmed failure to create a new generation", async () => {
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* () {
      yield snapshot("Partial answer", "running");
      throw new Error("connection lost");
    }),
  );
  const btw = make({ saved: saved(origins[0]) });
  await vi.waitFor(() => expect(btw.connectionError).toBeTruthy());
  expect(await btw.ask("Do not replace")).toBe(false);
  btw.retry(exchangeId);
  expect(createReply).not.toHaveBeenCalled();
  expect(retryReply).not.toHaveBeenCalled();
  expect(streamReply).toHaveBeenCalledWith(vaultId, replyId);
  vi.mocked(streamReply).mockImplementationOnce((_vault, id) =>
    Stream.make({ ...snapshot("Partial answer", "failed", id), error: "Saved failure" }),
  );
  btw.reconnect();
  await vi.waitFor(() => expect(btw.exchanges[0].status).toBe("failed"));
  expect(retryReply).not.toHaveBeenCalled();
  vi.mocked(retryReply).mockReturnValueOnce(Effect.fail(failure("offline")));
  await btw.retry(exchangeId);
  expect(btw.exchanges[0]).toMatchObject({ status: "failed", answer: "Partial answer", replyId });
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* (_vault, id) {
      yield snapshot("New partial answer", "running", id);
      throw new Error("connection lost again");
    }),
  );
  btw.retry(exchangeId);
  await vi.waitFor(() => expect(btw.connectionError).toBeTruthy());
  expect(btw.exchanges[0]).toMatchObject({
    answer: "New partial answer",
    replyId: nextReplyId,
    status: "running",
  });
  expect(btw.title).toBe("Canonical question");
});

it("keeps a conversation in the vault it started in after the selected vault changes", async () => {
  const otherVault = Uuid.make("00000000-0000-4000-8000-0000000000bb");
  let selected: Uuid | null = vaultId;
  const session = new Conversation({ vault: () => selected });
  threads.push(session);
  await session.ask("First question");
  await vi.waitFor(() => expect(session.exchanges[0]?.answer).toBe("Completed answer"));
  selected = otherVault;
  await session.ask("Follow up");
  await vi.waitFor(() => expect(session.exchanges[1]?.answer).toBe("Completed answer"));
  expect(vi.mocked(createReply).mock.calls.map(([vault]) => vault)).toEqual([vaultId, vaultId]);
  expect(vi.mocked(streamReply).mock.calls.map(([vault]) => vault)).toEqual([vaultId, vaultId]);
  expect(session.vaultId).toBe(vaultId);
});

it("replays a failed first message to the vault it was first sent to", async () => {
  const otherVault = Uuid.make("00000000-0000-4000-8000-0000000000bb");
  let selected: Uuid | null = vaultId;
  vi.mocked(createReply).mockReturnValueOnce(Effect.fail(failure("connection lost")));
  const session = new Conversation({ vault: () => selected });
  threads.push(session);
  expect(await session.ask("First question")).toBe(false);
  selected = otherVault;
  expect(await session.ask("First question")).toBe(true);
  expect(vi.mocked(createReply).mock.calls.map(([vault]) => vault)).toEqual([vaultId, vaultId]);
});

it("aborts only the disposed conversation and leaves another streaming", async () => {
  const finish = Promise.withResolvers<void>();
  const closed = vi.fn<(vault: Uuid) => void>();
  const otherVault = Uuid.make("00000000-0000-4000-8000-0000000000bb");
  vi.mocked(streamReply).mockImplementation((vault) =>
    Stream.make(snapshot("Streaming", "running")).pipe(
      Stream.concat(
        Stream.fromEffect(
          Effect.promise(async () => {
            await finish.promise;
            return snapshot("Finished");
          }),
        ),
      ),
      Stream.ensuring(Effect.sync(() => closed(vault))),
    ),
  );
  const first = make({ saved: saved(origins[0]) });
  const second = new Conversation({ saved: saved(origins[2]), vault: () => otherVault });
  threads.push(second);
  await vi.waitFor(() => expect(second.exchanges[0].answer).toBe("Streaming"));
  first.destroy();
  await vi.waitFor(() => expect(closed).toHaveBeenCalledExactlyOnceWith(vaultId));
  finish.resolve();
  await vi.waitFor(() => expect(second.exchanges[0].answer).toBe("Finished"));
  expect(first.exchanges[0].answer).toBe("Streaming");
});

it("hydrates saved origin and attached BTW without resubmitting either conversation", async () => {
  const detail = saved(origins[2]);
  const childId = SessionId.make("00000000-0000-4000-8000-000000000009");
  vi.mocked(streamReply).mockImplementationOnce((_vault, id) =>
    Stream.make({ ...snapshot("Completed answer", "completed", id), session_id: childId }),
  );
  const parent = saved(origins[0], "completed", "Parent answer");
  const session = make({
    saved: sessionData(
      { ...parent, session: { ...parent.session, origin_title: "Original document" } },
      { threads: [{ ...detail, session: { ...detail.session, id: childId } }] },
    ),
    initialQuery: "Do not resubmit",
    origin: origins[1],
  });
  await vi.waitFor(() =>
    expect(session.exchanges[0].btws[0].exchanges[0].answer).toBe("Completed answer"),
  );
  expect(createReply).not.toHaveBeenCalled();
  expect(session.origin).toEqual(origins[0]);
  expect(session.originTitle).toBe("Original document");
  expect(session.exchanges[0].answer).toBe("Parent answer");
  expect(session.exchanges[0].btws[0].sessionId).toBe(childId);
});

it.each([undefined, "wiki/test.md"])(
  "creates and follows up a conversation with origin %s without duplicating its creation callback",
  async (originPath) => {
    const onCreated = vi.fn();
    const origin =
      originPath === undefined
        ? null
        : ({
            kind: "document",
            doc_path: originPath,
            origin_scope: "vault",
            passage: null,
          } as const);
    const session = make({
      origin,
      onCreated,
      initialQuery: originPath === undefined ? undefined : "Start here",
    });
    if (originPath === undefined) void session.ask("Start here");
    await vi.waitFor(() => expect(session.exchanges[0]?.answer).toBe("Completed answer"));
    const first = vi.mocked(createReply).mock.calls[0][1];
    expect(first).not.toHaveProperty("mode");
    expect(first).toMatchObject({
      inline: false,
      session: { kind: "new" },
    });
    if (originPath === undefined) expect(first).not.toHaveProperty("origin_path");
    else expect(first).toMatchObject({ origin_path: originPath, session: { origin } });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(sessionId);
    await session.ask("Follow up");
    await vi.waitFor(() => expect(session.exchanges[1]?.answer).toBe("Completed answer"));
    expect(vi.mocked(createReply).mock.calls[1][1].session).toEqual({
      kind: "existing",
      id: sessionId,
    });
    expect(onCreated).toHaveBeenCalledTimes(1);
  },
);

it.each(["stopped", "completed"] as const)(
  "retains failed Stop as retryable, waits for %s confirmation and unlocks follow-up",
  async (status) => {
    const settling = Promise.withResolvers<void>();
    const terminal = Promise.withResolvers<void>();
    vi.mocked(streamReply).mockImplementationOnce(
      frames(async function* (_vault, id) {
        yield snapshot("Partial answer", "running", id);
        await settling.promise;
        yield snapshot("Partial answer", "settling", id);
        await terminal.promise;
        yield snapshot("Partial answer", status, id);
      }),
    );
    vi.mocked(stopReply).mockReturnValueOnce(Effect.fail(failure("offline")));
    const session = make();
    void session.ask("Question");
    expect(session.canStop).toBe(false);
    await vi.waitFor(() => expect(session.canStop).toBe(true));
    await session.stop();
    expect(session.stopStatus).toBe("failed");
    expect(session.canStop).toBe(true);
    const receipt = Promise.withResolvers<void>();
    vi.mocked(stopReply).mockReturnValueOnce(
      Effect.tryPromise({
        try: () => receipt.promise,
        catch: () => failure("Late Stop failure"),
      }),
    );
    const renewedStop = session.stop();
    await session.stop();
    expect(stopReply).toHaveBeenCalledTimes(2);
    expect(stopReply).toHaveBeenLastCalledWith(vaultId, session.exchanges[0].replyId);
    if (status === "stopped") {
      receipt.resolve();
      await renewedStop;
    }
    expect(session.stopStatus).toBe("requested");
    expect(session.phase).toBe("streaming");
    expect(session.exchanges[0].answer).toBe("Partial answer");
    settling.resolve();
    await vi.waitFor(() => expect(session.phase).toBe("finalizing"));
    if (status === "completed") {
      receipt.reject(new Error("Late Stop failure"));
      await renewedStop;
    }
    expect(session.stopStatus).toBeNull();
    expect(session.canStop).toBe(false);
    terminal.resolve();
    await vi.waitFor(() => expect(session.phase).toBe("done"));
    expect(session.exchanges[0]).toMatchObject({
      status,
      answer: "Partial answer",
      error: null,
    });
    await session.ask("Continue");
    await vi.waitFor(() => expect(session.exchanges[1]?.answer).toBe("Completed answer"));
  },
);

it.each([
  ["stopped", ""],
  ["stopped", "Partial answer"],
  ["completed", ""],
  ["failed", ""],
  ["failed", "Private partial answer"],
] as const)("hydrates %s with %j without regenerating", async (status, answer) => {
  const detail = saved(origins[0], status, answer);
  const views = [make({ saved: detail }), make({ saved: sessionData(detail) })];
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (const view of views) {
    expect(view.exchanges[0]).toMatchObject({
      answer,
      status,
      error: status === "failed" ? "Saved failure" : null,
    });
    expect(view.phase).toBe("done");
  }
  expect(streamReply).not.toHaveBeenCalled();
  expect(createReply).not.toHaveBeenCalled();
});

it("keeps a reply finalizing and preserves recorded content until terminal confirmation", async () => {
  const observed = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const detail = saved(origins[0], "completed", "Recorded answer");
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* (_vault, id) {
      yield snapshot("Stale running partial", "running", id, 6);
      observed.resolve();
      await finish.promise;
      yield snapshot("Stale terminal cache", "completed", id, 7);
    }),
  );
  const view = make({
    saved: {
      ...detail,
      activity: { reply_id: replyId, status: "settling" },
      exchanges: detail.exchanges.map((exchange) => ({ ...exchange, version: 5 })),
    },
  });
  await observed.promise;
  await vi.waitFor(() =>
    expect(view.exchanges[0]).toMatchObject({
      answer: "Recorded answer",
      status: "completed",
      version: 6,
    }),
  );
  expect(view.phase).toBe("finalizing");
  expect(view.canStop).toBe(false);
  expect(await view.ask("Must wait")).toBe(false);
  expect(createReply).not.toHaveBeenCalled();
  expect(retryReply).not.toHaveBeenCalled();
  finish.resolve();
  await vi.waitFor(() => expect(view.activity).toBeNull());
  expect(view.exchanges[0].answer).toBe("Recorded answer");
});

it("rejects stale/wrong-identity snapshots and reconnects the earlier active turn without generating", async () => {
  const detail = saved(origins[0], "running", "Hydrated partial");
  const event = detail.exchanges[0];
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* (_vault, id) {
      yield snapshot("Older partial", "running", id, 4);
      yield snapshot("Wrong attempt", "running", nextReplyId, 999);
      throw new Error("Disconnected");
    }),
  );
  vi.mocked(streamReply).mockImplementationOnce((_vault, id) =>
    Stream.make(snapshot("Completed answer", "completed", id, 6)),
  );
  const view = make({
    saved: {
      ...detail,
      exchanges: [
        { ...event, version: 5 },
        {
          ...event,
          exchange_id: Uuid.make("00000000-0000-4000-8000-000000000005"),
          reply_id: nextReplyId,
          status: "completed",
          answer: "Later exchange",
          version: null,
        },
      ],
    },
  });
  await vi.waitFor(() => expect(view.connectionError).toBeTruthy());
  expect(view.exchanges[0]).toMatchObject({
    answer: "Hydrated partial",
    version: 5,
  });
  expect(view.phase).toBe("streaming");
  expect(await view.ask("Must wait")).toBe(false);
  view.retry(exchangeId);
  expect(retryReply).not.toHaveBeenCalled();
  view.reconnect();
  await vi.waitFor(() => expect(view.activity).toBeNull());
  expect(view.connectionError).toBeNull();
  expect(vi.mocked(streamReply).mock.calls.map(([, id]) => id)).toEqual([replyId, replyId]);
  expect(view.exchanges.map((turn) => turn.answer)).toEqual(["Completed answer", "Later exchange"]);
  expect(createReply).not.toHaveBeenCalled();
  expect(retryReply).not.toHaveBeenCalled();
});

it("allows Stop again when reconnect cancels an unconfirmed Stop request", async () => {
  const resumed = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* (_vault, id) {
      yield snapshot("Partial", "running", id);
      throw new Error("Disconnected");
    }),
  );
  vi.mocked(streamReply).mockImplementationOnce(
    frames(async function* (_vault, id) {
      yield snapshot("Partial", "running", id);
      resumed.resolve();
      await finish.promise;
      yield snapshot("Saved", "stopped", id);
    }),
  );
  const interrupted = vi.fn();
  const started = Promise.withResolvers<void>();
  vi.mocked(stopReply).mockReturnValueOnce(
    Effect.callback<never>((_resume) => {
      started.resolve();
      return Effect.sync(interrupted);
    }),
  );
  const view = make({ saved: sessionData(saved(origins[0])) });
  await vi.waitFor(() => expect(view.connectionError).toBeTruthy());
  const stopping = view.stop();
  expect(view.stopStatus).toBe("requested");
  await started.promise;
  view.reconnect();
  await resumed.promise;
  await stopping;
  expect(interrupted).toHaveBeenCalledOnce();
  expect(view.canStop).toBe(true);
  expect(createReply).not.toHaveBeenCalled();
  expect(retryReply).not.toHaveBeenCalled();
  finish.resolve();
  await vi.waitFor(() => expect(view.activity).toBeNull());
});

describe("retry acknowledgment", () => {
  it.each(["completed", "failed"] as const)(
    "redelivers the accepted identity after the replacement has %s",
    async (outcome) => {
      const accepted = new Map<Uuid, Uuid>();
      let loseAcknowledgment = true;
      vi.mocked(retryReply).mockImplementation((_vault, previousId, nextId) =>
        Effect.suspend(() => {
          const existing = accepted.get(previousId);
          if (existing !== undefined && existing !== nextId)
            return Effect.fail(failure("Retry already accepted"));
          accepted.set(previousId, nextId);
          if (loseAcknowledgment) {
            loseAcknowledgment = false;
            return Effect.fail(failure("Acknowledgment lost"));
          }
          return Effect.succeed({ session_id: sessionId, reply_id: nextId });
        }),
      );
      vi.mocked(streamReply).mockImplementation((_vault, id) =>
        Stream.make({
          ...snapshot("Recorded retry", outcome, id),
          error: outcome === "failed" ? "Saved failure" : null,
        }),
      );
      const view = make({ saved: saved(origins[0], "failed", "Original partial") });
      const retry = () => view.retry(exchangeId);
      await retry();
      expect(view.exchanges[0]).toMatchObject({
        status: "failed",
        replyId,
        answer: "Original partial",
      });
      expect(streamReply).not.toHaveBeenCalled();
      retry();
      expect(vi.mocked(retryReply).mock.calls[1].slice(0, 3)).toEqual(
        vi.mocked(retryReply).mock.calls[0].slice(0, 3),
      );
      await vi.waitFor(() => expect(view.exchanges[0].answer).toBe("Recorded retry"));
      expect(view.exchanges[0].status).toBe(outcome);
      expect(view.exchanges[0].replyId).toBe(accepted.get(replyId));
      expect(accepted.size).toBe(1);
      expect(createReply).not.toHaveBeenCalled();
      if (outcome === "failed") {
        retry();
        await vi.waitFor(() => expect(view.exchanges[0].status).toBe("failed"));
        const [, previousId, nextId] = vi.mocked(retryReply).mock.calls[2];
        expect(previousId).toBe(accepted.get(replyId));
        expect(nextId).not.toBe(previousId);
        expect(accepted.size).toBe(2);
      }
    },
  );
});

it("keeps an unavailable saved note noneditable, nondismissible and distinct from an empty draft", async () => {
  const parent = saved(origins[0], "completed", "Parent answer");
  const child = saved(origins[2], "completed");
  const childId = SessionId.make("00000000-0000-4000-8000-000000000009");
  const view = make({
    saved: sessionData(parent, {
      threads: [
        {
          availability: "unavailable",
          detail: "History unavailable",
          session: { ...child.session, id: childId },
        },
      ],
    }),
  });
  const note = view.exchanges[0].btws[0];
  await Promise.resolve();
  expect(note.sessionId).toBe(childId);
  expect(note.unavailable).toBeTruthy();
  expect(note.draft).toBe(false);
  expect(note.canAsk).toBe(false);
  expect(await note.ask("Do not replace missing history")).toBe(false);
  view.dismissBtw(note.id);
  expect(view.exchanges[0].btws).toHaveLength(1);
  expect(streamReply).not.toHaveBeenCalled();
  expect(createReply).not.toHaveBeenCalled();
});
