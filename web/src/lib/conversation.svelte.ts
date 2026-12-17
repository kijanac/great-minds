import { browser } from "$app/env";
import { newUuid, replyRequest } from "@great-minds/client";
import { sessionLabel } from "@great-minds/domain";
import type {
  CreateReplyRequest,
  Passage,
  SessionActivity,
  SessionDetail,
  SessionId,
  SessionOrigin,
  SessionResponse,
  Uuid,
} from "@great-minds/domain";

import { run, stream } from "#lib/api/app.ts";
import { createReply, retryReply, stopReply, streamReply } from "#lib/api/replies.ts";
import { generateSessionTitle, renameSession } from "#lib/api/sessions.ts";
import { queryClient } from "#lib/query-client.ts";
import { applyReplySnapshot } from "#lib/reply-turn.ts";
import type { Exchange, Phase, SelectionInfo, StopStatus, ThreadLike } from "#lib/types.ts";
import { genId, isAbortError } from "#lib/utils.ts";

export interface ConversationOptions {
  vault: () => Uuid | null;
  saved?: SessionDetail | SessionResponse;
  origin?: SessionOrigin | null;
  initialQuery?: string;
  onCreated?: (sessionId: SessionId) => void;
}

export class Conversation implements ThreadLike {
  activity = $state<SessionActivity | null>(null);
  connectionError = $state<string | null>(null);
  exchanges = $state<Exchange[]>([]);
  sessionId = $state<SessionId | null>(null);
  #failedSubmission = $state.raw<CreateReplyRequest | null>(null);
  #stopAction = $state.raw<{ readonly status: StopStatus } | null>(null);
  readonly id: string;
  readonly origin: SessionOrigin | null;
  readonly originTitle: string | null;
  readonly passage: Passage | null;
  readonly createdAt: Date | null;
  readonly unavailable: string | null;

  savedTitle = $state<string | null>(null);
  generatingTitle = $state(false);
  readonly #opening: string | undefined;
  #vault: () => Uuid | null;
  #vaultId = $state<Uuid | null>(null);
  #onCreated: ((sessionId: SessionId) => void) | undefined;
  #idempotencyKey: Uuid | null = null;
  #retry: { previousReplyId: Uuid; replyId: Uuid } | null = null;
  #abortController: AbortController | null = null;
  #destroyed = false;

  constructor(options: ConversationOptions) {
    const { saved } = options;
    this.#vault = options.vault;
    this.#vaultId = saved ? options.vault() : null;
    this.sessionId = saved?.session.id ?? null;
    this.id = this.sessionId === null ? genId("thread") : `thread:${this.sessionId}`;
    this.origin = saved ? saved.session.origin : (options.origin ?? null);
    this.originTitle = saved?.session.origin_title ?? null;
    this.savedTitle = saved?.session.title ?? null;
    this.#opening = saved?.session.query;
    this.createdAt = saved?.session.created_at ?? null;
    this.unavailable = saved?.availability === "unavailable" ? saved.detail : null;
    this.passage = this.origin?.passage ?? null;
    this.#onCreated = options.onCreated;
    const content = saved?.availability === "available" ? saved : null;
    this.exchanges = (content?.exchanges ?? []).map((exchange) => ({
      id: exchange.exchange_id,
      query: exchange.query,
      sources: exchange.sources,
      answer: exchange.answer,
      citations: exchange.citations,
      btws: [],
      replyId: exchange.reply_id,
      status: exchange.status,
      version: exchange.version,
      error: exchange.error,
    }));
    this.activity = content?.activity ?? null;
    for (const child of saved !== undefined && "threads" in saved ? saved.threads : []) {
      const origin = child.session.origin;
      if (origin?.kind !== "answer") continue;
      this.exchanges
        .find((exchange) => exchange.id === origin.exchange_id)
        ?.btws.push(new Conversation({ saved: child, vault: () => this.vaultId }));
    }

    if (browser) {
      queueMicrotask(() => {
        if (this.#destroyed) return;
        if (content === null && this.unavailable === null && options.initialQuery) {
          void this.#runExchange(options.initialQuery, false);
        } else {
          this.#resumePendingReplies();
        }
      });
    }
  }

  get vaultId(): Uuid | null {
    return this.#vaultId;
  }

  get title(): string {
    return sessionLabel({
      title: this.savedTitle,
      query: this.#opening ?? this.exchanges[0]?.query ?? "",
    });
  }

  async saveTitle(name?: string): Promise<boolean> {
    const vault = this.vaultId;
    const id = this.sessionId;
    if (!vault || !id || (name === undefined && (this.generatingTitle || this.savedTitle !== null)))
      return false;
    if (name === undefined) this.generatingTitle = true;
    try {
      const { title } = await (name === undefined
        ? generateSessionTitle(vault, id)
        : renameSession(vault, id, name));
      if (name !== undefined || this.savedTitle === null) this.savedTitle = title;
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      return true;
    } catch {
      return false;
    } finally {
      if (name === undefined) this.generatingTitle = false;
    }
  }

  get draft(): boolean {
    return this.sessionId === null;
  }

  get phase(): Phase {
    const pending = this.activity
      ? this.exchanges.find((exchange) => exchange.replyId === this.activity?.reply_id)
      : this.exchanges.find((exchange) => exchange.status === "running");

    if (this.activity?.status === "settling" || (this.activity && pending?.status !== "running"))
      return "finalizing";
    if (pending?.status === "running") return pending.answer.length > 0 ? "streaming" : "searching";
    return this.exchanges.length > 0 ? "done" : "idle";
  }

  get canAsk(): boolean {
    return this.unavailable === null && (this.phase === "idle" || this.phase === "done");
  }

  get stopStatus(): StopStatus | null {
    return this.#stopAction?.status ?? null;
  }

  get canStop(): boolean {
    return (
      this.activity !== null &&
      this.activity.status !== "settling" &&
      this.stopStatus !== "requested"
    );
  }

  get submissionFailed(): boolean {
    return this.#failedSubmission !== null;
  }

  get retryTarget() {
    const exchange = this.exchanges.at(-1);
    return exchange?.status === "failed" && exchange.replyId !== undefined && this.phase === "done"
      ? { exchange, replyId: exchange.replyId }
      : null;
  }

  destroy = (): void => {
    this.#destroyed = true;
    this.#retry = null;
    this.#stopAction = null;
    this.#abortController?.abort();
    for (const exchange of this.exchanges) {
      for (const btw of exchange.btws) btw.destroy();
    }
  };

  #updateExchange = (id: Uuid, patch: Partial<Exchange>): void => {
    this.exchanges = this.exchanges.map((exchange) =>
      exchange.id === id ? { ...exchange, ...patch } : exchange,
    );
  };

  #observe = (): AbortSignal => {
    this.#abortController?.abort();
    this.#abortController = new AbortController();
    return this.#abortController.signal;
  };

  #tailExchange = async (
    vaultId: Uuid,
    exchangeId: Uuid,
    replyId: Uuid,
    signal: AbortSignal,
  ): Promise<void> => {
    try {
      for await (const snapshot of stream(streamReply(vaultId, replyId), signal)) {
        if (signal.aborted || snapshot.session_id !== this.sessionId) return;
        const current = this.exchanges.find((exchange) => exchange.id === exchangeId);
        if (current?.replyId !== replyId) return;
        const updated = applyReplySnapshot(current, snapshot);
        if (updated === null) continue;
        this.#updateExchange(exchangeId, updated.exchange);
        this.activity = updated.activity;
        if (updated.activity === null || updated.activity.status === "settling")
          this.#stopAction = null;
      }
    } catch (error) {
      if (isAbortError(error) || signal.aborted) return;
      console.error("Failed to resume reply:", error);
    }
    if (!signal.aborted && this.activity?.reply_id === replyId) {
      this.connectionError = "Live updates are unavailable. Reconnect to check this response.";
      if (this.stopStatus === "requested") this.#stopAction = null;
    }
  };

  reconnect = (): void => {
    if (this.#destroyed) return;
    if (this.stopStatus === "requested") this.#stopAction = null;
    this.connectionError = null;
    this.#resumePendingReplies();
  };

  #resumePendingReplies = (): void => {
    const pendingExchange = this.exchanges.find(
      (exchange) => exchange.replyId === this.activity?.reply_id,
    );
    const vaultId = this.#vaultId;
    if (vaultId !== null && pendingExchange?.replyId) {
      void this.#tailExchange(
        vaultId,
        pendingExchange.id,
        pendingExchange.replyId,
        this.#observe(),
      );
    }
  };

  #makeRequest = (question: string, inline: boolean): CreateReplyRequest => {
    const origin = this.origin;
    return replyRequest({
      question,
      exchangeId: newUuid(),
      inline,
      originScope: origin?.kind === "document" ? origin.origin_scope : "vault",
      ...(this.sessionId === null && origin?.kind === "document" && origin.passage === null
        ? { originPath: origin.doc_path }
        : {}),
      conversation:
        this.sessionId !== null
          ? { kind: "existing", id: this.sessionId }
          : {
              kind: "new",
              idempotencyKey: (this.#idempotencyKey ??= newUuid()),
              ...(origin ? { origin } : {}),
            },
    });
  };

  #runExchange = async (question: string, inline: boolean): Promise<boolean> => {
    const payload =
      this.#failedSubmission?.question === question
        ? this.#failedSubmission
        : this.#makeRequest(question, inline);
    const vaultId = (this.#vaultId ??= this.#vault());
    this.connectionError = null;
    if (vaultId === null) {
      this.#failedSubmission = payload;
      return false;
    }
    const exchangeId = payload.exchange_id;
    this.#failedSubmission = null;
    this.exchanges = [
      ...this.exchanges,
      {
        id: exchangeId,
        query: payload.question,
        sources: [],
        answer: "",
        citations: [],
        btws: [],
        status: "running",
        version: null,
      },
    ];

    const signal = this.#observe();
    let created;
    try {
      created = await run(createReply(vaultId, payload), { signal });
    } catch (error) {
      this.exchanges = this.exchanges.filter((exchange) => exchange.id !== exchangeId);
      if (isAbortError(error) || signal.aborted) return false;
      console.error("Query failed:", error);
      this.#failedSubmission = payload;
      return false;
    }

    if (signal.aborted) return false;
    this.#updateExchange(exchangeId, { replyId: created.reply_id });
    this.activity = { reply_id: created.reply_id, status: "running" };
    if (this.sessionId === null) {
      this.sessionId = created.session_id;
      this.#onCreated?.(created.session_id);
      void this.saveTitle();
    }
    void this.#tailExchange(vaultId, exchangeId, created.reply_id, signal);
    return true;
  };

  ask = (question: string, inline = false): Promise<boolean> => {
    if (this.#destroyed || !this.canAsk || !question.trim()) return Promise.resolve(false);
    return this.#runExchange(question, inline);
  };

  retry = async (exchangeId: Uuid): Promise<void> => {
    if (this.#destroyed) return;
    const target = this.retryTarget;
    if (target?.exchange.id !== exchangeId) return;
    const { exchange: previous, replyId } = target;
    const vaultId = this.#vaultId;
    if (vaultId === null) return;
    const attempt =
      this.#retry?.previousReplyId === replyId
        ? this.#retry
        : { previousReplyId: replyId, replyId: newUuid() };
    this.#retry = attempt;
    this.#updateExchange(exchangeId, {
      sources: [],
      answer: "",
      citations: [],
      status: "running",
      version: null,
      error: null,
    });
    this.connectionError = null;
    const signal = this.#observe();
    try {
      const created = await run(retryReply(vaultId, attempt.previousReplyId, attempt.replyId), {
        signal,
      });
      if (signal.aborted) return;
      this.#retry = null;
      this.#updateExchange(exchangeId, { replyId: created.reply_id });
      this.activity = { reply_id: created.reply_id, status: "running" };
      void this.#tailExchange(vaultId, exchangeId, created.reply_id, signal);
    } catch (error) {
      if (isAbortError(error) || signal.aborted) return;
      console.error("Reply retry failed:", error);
      this.#updateExchange(exchangeId, previous);
    }
  };

  stop = async (): Promise<void> => {
    const replyId = this.activity?.reply_id;
    const vaultId = this.#vaultId;
    if (this.#destroyed || replyId === undefined || vaultId === null || !this.canStop) return;
    const action = { status: "requested" } as const;
    this.#stopAction = action;
    try {
      await run(stopReply(vaultId, replyId), { signal: this.#abortController?.signal });
    } catch (error) {
      if (isAbortError(error) || this.#stopAction !== action) return;
      this.#stopAction = { status: "failed" };
    }
  };

  clearSubmissionFailure = (): void => {
    this.#failedSubmission = null;
  };

  startBtw = (info: SelectionInfo): void => {
    if (!this.sessionId) return;
    const exchange = this.exchanges.find((item) => item.id === info.exchangeId);

    if (
      !exchange ||
      (exchange.status !== "completed" && exchange.status !== "stopped") ||
      this.activity?.reply_id === exchange.replyId
    )
      return;

    exchange.btws.push(
      new Conversation({
        vault: () => this.vaultId,
        origin: {
          kind: "answer",
          session_id: this.sessionId,
          exchange_id: info.exchangeId,
          passage: info.passage,
        },
      }),
    );
  };

  dismissBtw = (btwId: string): void => {
    this.exchanges = this.exchanges.map((exchange) => {
      const target = exchange.btws.find((btw) => btw.id === btwId);
      if (!target?.draft || target.exchanges.length > 0) return exchange;
      target.destroy();
      return {
        ...exchange,
        btws: exchange.btws.filter((btw) => btw.id !== btwId),
      };
    });
  };
}
