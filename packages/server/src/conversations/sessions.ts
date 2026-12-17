import {
  AccountDatabase,
  replies,
  sessions,
  userDocuments,
  vaults,
  VaultFiles,
} from "@great-minds/database";
import {
  BadRequest,
  citationsOf,
  composeAnchoredQuestion,
  Conflict,
  Forbidden,
  isReplyPending,
  NotFound,
  ServiceUnavailable,
  SessionActivity,
  type AccountConversationPage,
  type PageParams,
  type SearchablePageParams,
  type PromoteExchangeResponse,
  type SessionContent,
  type SessionDetail,
  type SessionExchange,
  type SessionId,
  type SessionOverview,
  type SessionPage,
  type SessionResponse,
  type Uuid,
} from "@great-minds/domain";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Result } from "effect";

import { acceptedRequestFor } from "./history/admission.ts";
import {
  type ConversationHistory,
  hasUsableAnswer,
  type SettledOrPendingAttempt,
  verifyHistoryReceipt,
} from "./history/history.ts";
import { acknowledgedReceipt, sessionReceipt } from "./history/rows.ts";
import { isPublished, projectSession, type PublishedExchange } from "./history/presentation.ts";
import { historyPath, HistoryStore } from "./history/store.ts";
import type { OriginPassage } from "./research/state.ts";
import { IngestService } from "../sources/ingest.ts";
import type { LlmMessage } from "../platform/llm.ts";
import {
  buildSessionExchangeDocument,
  openingSentence,
  sessionExchangePath,
} from "../platform/markdown.ts";
import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import { ProposalsService } from "../sources/proposals.ts";
import { identifySourceMarkdown, sourceIdForKey } from "../sources/source-identity.ts";
import { SourceDocumentsService } from "../sources/source-documents.ts";
import { containsText } from "../sources/source-query.ts";
import { ContentStorage, userOwner } from "../platform/storage.ts";
import {
  credentialVaultIds,
  credentialVaults,
  type EditorGrant,
  type MemberGrant,
  VaultAccessService,
} from "../vaults/vault-access.ts";
import { deleteSessions, setSessionTitle } from "./session-state.ts";
import { makeTitleGenerator } from "./session-title.ts";
import { discardSessionShares } from "./share-state.ts";
import { SMALL_FAN_OUT } from "../platform/policy.ts";
import { logWarn } from "../platform/logging.ts";

type SessionRow = typeof sessions.$inferSelect;
type SessionReadError = Forbidden | NotFound | ServiceUnavailable;

export type ReplyTranscript = {
  readonly prior: readonly LlmMessage[];
  readonly question: string;
  readonly typedQuestion: string;
  readonly originPassages: readonly OriginPassage[];
};

type SessionsServiceShape = {
  readonly readTranscript: (
    userId: Uuid,
    vaultId: Uuid,
    sessionId: SessionId,
    replyId: Uuid,
  ) => Effect.Effect<ReplyTranscript, SessionReadError>;
  readonly readReplyQuestion: (
    userId: Uuid,
    vaultId: Uuid,
    sessionId: SessionId,
    replyId: Uuid,
  ) => Effect.Effect<string, SessionReadError>;
  readonly promoteExchange: (
    grant: EditorGrant,
    sessionId: SessionId,
    exchangeId: Uuid,
  ) => Effect.Effect<PromoteExchangeResponse, BadRequest | Conflict | SessionReadError>;
  readonly renameSession: (
    grant: MemberGrant,
    sessionId: SessionId,
    title: string,
  ) => Effect.Effect<{ title: string }, NotFound>;
  readonly generateSessionTitle: (
    grant: MemberGrant,
    sessionId: SessionId,
  ) => Effect.Effect<{ title: string }, NotFound | ServiceUnavailable>;
  readonly listSessions: (
    grant: MemberGrant,
    params: PageParams,
  ) => Effect.Effect<SessionPage, Forbidden>;
  readonly listAccountSessions: (
    userId: Uuid,
    params: SearchablePageParams,
  ) => Effect.Effect<AccountConversationPage>;
  readonly deleteConversation: (
    userId: Uuid,
    sessionId: SessionId,
  ) => Effect.Effect<void, Conflict | Forbidden | NotFound>;
  readonly listSessionsByOrigin: (
    grant: MemberGrant,
    docPath: string,
  ) => Effect.Effect<readonly SessionDetail[], SessionReadError>;
  readonly readSession: (
    userId: Uuid,
    vaultId: Uuid,
    sessionId: SessionId,
  ) => Effect.Effect<SessionResponse, SessionReadError>;
  readonly readPublication: (
    userId: Uuid,
    vaultId: Uuid,
    sessionId: SessionId,
  ) => Effect.Effect<readonly PublishedExchange[], SessionReadError>;
};

export class SessionsService extends Context.Service<SessionsService, SessionsServiceShape>()(
  "@great-minds/server/SessionsService",
) {}

const attemptFor = (history: ConversationHistory, replyId: Uuid) =>
  history.turns
    .flatMap((turn) => turn.attempts)
    .find((attempt) => attempt.accepted.reply_id === replyId);

const requireAttempt = (history: ConversationHistory, replyId: Uuid) => {
  const attempt = attemptFor(history, replyId);
  return attempt === undefined
    ? Effect.fail(new NotFound({ detail: "Reply not found in conversation history" }))
    : Effect.succeed(attempt);
};

const questionOf = (history: ConversationHistory, attempt: SettledOrPendingAttempt) => {
  const passage = history.header.origin?.passage ?? null;
  return attempt.accepted.parent_reply_id === null && passage !== null
    ? composeAnchoredQuestion(passage, attempt.accepted.question)
    : attempt.accepted.question;
};

const makeSessions = Effect.gen(function* () {
  const db = yield* AccountDatabase;
  const vaultFiles = yield* VaultFiles;
  const access = yield* VaultAccessService;
  const histories = yield* HistoryStore;
  const generateTitle = yield* makeTitleGenerator;
  const sourceDocuments = yield* SourceDocumentsService;
  const proposals = yield* ProposalsService;
  const ingest = yield* IngestService;
  const storage = yield* ContentStorage;

  const unavailable = () =>
    new ServiceUnavailable({
      detail: "Conversation history is unavailable; no content has been discarded",
    });

  const ownedSession = (userId: Uuid, vaultId: Uuid, sessionId: SessionId) =>
    db
      .query((d) =>
        d
          .select()
          .from(sessions)
          .where(
            and(
              eq(sessions.vaultId, vaultId),
              eq(sessions.id, sessionId),
              eq(sessions.userId, userId),
            ),
          )
          .limit(1),
      )
      .pipe(Effect.map((rows) => rows[0]));

  const requireSessionOwner = (userId: Uuid, vaultId: Uuid, sessionId: SessionId) =>
    Effect.gen(function* () {
      const row = yield* ownedSession(userId, vaultId, sessionId);
      if (row === undefined) return yield* new NotFound({ detail: "Session not found" });
      return row;
    });

  const loadHistory = (row: SessionRow) =>
    Effect.gen(function* () {
      const file = yield* histories.read(
        { user_id: row.userId, session_id: row.id },
        yield* acknowledgedReceipt(row),
      );
      return file.history;
    }).pipe(
      Effect.tapError((error) =>
        logWarn("conversation_history_unavailable", {
          session_id: row.id,
          vault_id: row.vaultId,
          error_tag: error._tag,
          error_message: error.message,
        }),
      ),
      Effect.mapError(unavailable),
    );

  const readableSession = (userId: Uuid, vaultId: Uuid, sessionId: SessionId) =>
    Effect.gen(function* () {
      const scope = yield* access.membership(userId, vaultId);
      const row = yield* ownedSession(userId, vaultId, sessionId);
      if (row !== undefined) return { row, member: Option.isSome(scope) };
      if (Option.isNone(scope))
        return yield* new Forbidden({ detail: "Only vault members can perform this action" });
      return yield* new NotFound({ detail: "Session not found" });
    });

  const confirmAccess = (userId: Uuid, vaultId: Uuid, ids: readonly SessionId[], member = true) =>
    Effect.gen(function* () {
      if (ids.length > 0) {
        const owned = yield* db.query((d) =>
          d
            .select({ id: sessions.id })
            .from(sessions)
            .where(
              and(
                eq(sessions.vaultId, vaultId),
                eq(sessions.userId, userId),
                inArray(sessions.id, [...ids]),
              ),
            ),
        );
        if (owned.length !== new Set(ids).size)
          return yield* new NotFound({ detail: "Session not found" });
      }
      if (member) yield* access.requireMember(userId, vaultId);
      else yield* access.membership(userId, vaultId);
    });

  const confirmReceipt = (row: SessionRow, history: ConversationHistory) =>
    Effect.gen(function* () {
      const receipt = sessionReceipt(row);
      if (
        receipt === undefined ||
        history.header.author_id !== row.userId ||
        Result.isFailure(verifyHistoryReceipt(history, receipt))
      )
        return yield* unavailable();
    });

  const ownedHistory = (userId: Uuid, vaultId: Uuid, sessionId: SessionId) =>
    Effect.gen(function* () {
      yield* access.requireMember(userId, vaultId);
      const history = yield* loadHistory(yield* requireSessionOwner(userId, vaultId, sessionId));
      yield* confirmReceipt(yield* requireSessionOwner(userId, vaultId, sessionId), history);
      yield* access.requireMember(userId, vaultId);
      return history;
    });

  const readContent = (row: SessionRow) =>
    Effect.gen(function* () {
      const history = yield* loadHistory(row);
      const active = yield* db.transaction((tx) =>
        Effect.gen(function* () {
          const [current] = yield* tx
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.id, row.id),
                eq(sessions.vaultId, row.vaultId),
                eq(sessions.userId, row.userId),
              ),
            );
          if (current === undefined) return yield* new NotFound({ detail: "Session not found" });
          yield* confirmReceipt(current, history);
          const live = yield* tx
            .select()
            .from(replies)
            .where(
              and(
                eq(replies.sessionId, row.id),
                eq(replies.vaultId, row.vaultId),
                inArray(replies.status, SessionActivity.fields.status.literals),
              ),
            );
          return live[0];
        }),
      );
      const exchanges = projectSession(history);
      if (
        history.turns.some(
          (turn) => turn.latest.settlement === null && turn.latest.accepted.reply_id !== active?.id,
        )
      )
        return yield* unavailable();
      if (active === undefined) return { exchanges, activity: null } satisfies SessionContent;
      if (active.userId !== row.userId) return yield* unavailable();
      const saved = exchanges.find((exchange) => exchange.reply_id === active.id);
      const replace = (target: SessionExchange, next: SessionExchange) =>
        exchanges.map((exchange) => (exchange === target ? next : exchange));
      if (saved !== undefined && saved.status !== "running")
        return {
          exchanges: replace(saved, { ...saved, version: active.version }),
          activity: { reply_id: active.id, status: "settling" },
        } satisfies SessionContent;
      if (!isReplyPending(active.status)) return yield* unavailable();
      const activity = { reply_id: active.id, status: active.status };
      if (saved !== undefined)
        return {
          exchanges: replace(saved, {
            ...saved,
            version: active.version,
            answer: active.answer,
            citations: citationsOf(active.answer),
            sources: active.sources,
          }),
          activity,
        } satisfies SessionContent;
      if (active.status !== "admitting") return yield* unavailable();
      const request = yield* acceptedRequestFor(active).pipe(Effect.mapError(unavailable));
      const pending: SessionExchange = {
        exchange_id: request.command.exchange_id,
        reply_id: active.id,
        version: active.version,
        status: "running",
        error: null,
        query: request.command.question,
        answer: "",
        citations: [],
        sources: [],
        ts: request.accepted_at,
      };
      const previous = exchanges.find((exchange) => exchange.exchange_id === pending.exchange_id);
      return {
        exchanges: previous === undefined ? [...exchanges, pending] : replace(previous, pending),
        activity,
      } satisfies SessionContent;
    });

  const originTitles = (userId: Uuid, vaultId: Uuid, rows: readonly SessionRow[]) =>
    Effect.gen(function* () {
      const parents = new Set<SessionId>();
      const personal = new Set<string>();
      const vault = new Set<string>();
      for (const { origin } of rows) {
        if (origin === null) continue;
        if (origin.kind === "answer") parents.add(origin.session_id);
        else (origin.origin_scope === "personal" ? personal : vault).add(origin.doc_path);
      }
      const known = new Map(rows.map((row) => [row.id, row.title ?? row.query]));
      const missing = [...parents].filter((id) => !known.has(id));
      const [questions, references, sources] = yield* Effect.all(
        [
          missing.length === 0
            ? Effect.succeed([])
            : db.query((d) =>
                d
                  .select({ id: sessions.id, title: sessions.title, query: sessions.query })
                  .from(sessions)
                  .where(
                    and(
                      eq(sessions.vaultId, vaultId),
                      eq(sessions.userId, userId),
                      inArray(sessions.id, missing),
                    ),
                  ),
              ),
          personal.size === 0
            ? Effect.succeed([])
            : db.query((d) =>
                d
                  .select({ path: userDocuments.filePath, title: userDocuments.title })
                  .from(userDocuments)
                  .where(
                    and(
                      eq(userDocuments.userId, userId),
                      inArray(userDocuments.filePath, [...personal]),
                    ),
                  ),
              ),
          sourceDocuments.titlesByPath(vaultId, [...vault]),
        ],
        { concurrency: 3 },
      );
      for (const question of questions) known.set(question.id, question.title ?? question.query);
      const referenceTitles = new Map(references.map((row) => [row.path, row.title]));
      return (row: SessionRow): SessionOverview => {
        const origin = row.origin;
        return {
          id: row.id,
          query: row.query,
          title: row.title,
          created_at: row.createdAt,
          updated_at: row.updatedAt,
          user_id: row.userId,
          origin,
          origin_title:
            origin === null
              ? null
              : origin.kind === "answer"
                ? (known.get(origin.session_id) ?? null)
                : origin.origin_scope === "personal"
                  ? (referenceTitles.get(origin.doc_path) ?? null)
                  : (sources.get(origin.doc_path) ?? null),
        };
      };
    });

  const sessionDetail = (row: SessionRow, session: SessionOverview) =>
    readContent(row).pipe(
      Effect.map((content): SessionDetail => ({ availability: "available", session, ...content })),
      Effect.catchTag("ServiceUnavailable", (error) =>
        Effect.succeed<SessionDetail>({
          availability: "unavailable",
          session,
          detail: error.detail,
        }),
      ),
    );

  const readPublication = (userId: Uuid, vaultId: Uuid, sessionId: SessionId) =>
    ownedHistory(userId, vaultId, sessionId).pipe(
      Effect.map((history) => projectSession(history).filter(isPublished)),
    );

  const saveTitle = (
    grant: MemberGrant,
    id: SessionId,
    title: string,
    mode: "rename" | "generate",
  ) =>
    Effect.gen(function* () {
      const [saved] = yield* db.transaction((tx) =>
        setSessionTitle(tx, { ...grant, id }, title, mode),
      );
      if (!saved?.title) return yield* new NotFound({ detail: "Session not found" });
      return { title: saved.title };
    });

  return {
    renameSession: (grant, id, title) => saveTitle(grant, id, title, "rename"),
    generateSessionTitle: (grant, id) =>
      Effect.gen(function* () {
        const row = yield* requireSessionOwner(grant.userId, grant.vaultId, id);
        if (row.title !== null) return { title: row.title };
        const overview = yield* originTitles(grant.userId, grant.vaultId, [row]);
        const title = yield* generateTitle(grant, overview(row));
        return yield* saveTitle(grant, id, title, "generate");
      }),
    readReplyQuestion: (userId, vaultId, sessionId, replyId) =>
      Effect.gen(function* () {
        const history = yield* ownedHistory(userId, vaultId, sessionId);
        return questionOf(history, yield* requireAttempt(history, replyId));
      }),
    readTranscript: (userId, vaultId, sessionId, replyId) =>
      Effect.gen(function* () {
        let history = yield* ownedHistory(userId, vaultId, sessionId);
        const originPassages: OriginPassage[] = [];
        let priorLength = 0;
        const attempt = yield* requireAttempt(history, replyId);
        const question = questionOf(history, attempt);
        let parent =
          attempt.accepted.parent_reply_id === null
            ? history.header.context
            : { session_id: sessionId, reply_id: attempt.accepted.parent_reply_id };
        const visited = new Set([`${sessionId}:${replyId}`]);
        const chain: (readonly LlmMessage[])[] = [];
        while (parent !== null) {
          const key = `${parent.session_id}:${parent.reply_id}`;
          if (visited.has(key))
            return yield* new ServiceUnavailable({
              detail: "Conversation context contains a cycle",
            });
          visited.add(key);
          if (history.header.session_id !== parent.session_id) {
            history = yield* ownedHistory(userId, vaultId, parent.session_id);
          }
          const previous = attemptFor(history, parent.reply_id);
          if (!hasUsableAnswer(previous) || previous.settlement.context_messages === null) {
            return yield* new ServiceUnavailable({
              detail: "Recorded conversation context is unavailable",
            });
          }
          const messages = previous.settlement.context_messages;
          chain.push(messages);
          priorLength += messages.length;
          const passage = history.header.origin?.passage;
          if (previous.accepted.parent_reply_id === null && passage) {
            const questionIndex = messages.findIndex((message) => message.role === "user");
            if (questionIndex >= 0)
              originPassages.push({
                fromEnd: priorLength - questionIndex,
                text: composeAnchoredQuestion(passage, "").trim(),
              });
          }
          parent =
            previous.accepted.parent_reply_id === null
              ? history.header.context
              : {
                  session_id: history.header.session_id,
                  reply_id: previous.accepted.parent_reply_id,
                };
        }
        return {
          question,
          typedQuestion: attempt.accepted.question,
          prior: chain.reverse().flat(),
          originPassages: originPassages.reverse(),
        };
      }),
    promoteExchange: ({ userId, vaultId, role }, sessionId, exchangeId) =>
      Effect.gen(function* () {
        const row = yield* requireSessionOwner(userId, vaultId, sessionId);
        const sourceId = sourceIdForKey(vaultId, `session:${sessionId}:${exchangeId}`);
        const dest = sessionExchangePath(exchangeId, sourceId);
        if (role === "owner") {
          const existing = yield* sourceDocuments.getById(vaultId, sourceId);
          if (Option.isSome(existing))
            return {
              mode: "ingested" as const,
              path: existing.value.filePath,
              title: existing.value.title,
              document_id: sourceId,
              proposal_id: null,
            };
        } else {
          const existing = yield* proposals.findPendingForDest(vaultId, dest);
          if (Option.isSome(existing))
            return {
              mode: "proposed" as const,
              path: dest,
              title: existing.value.title,
              document_id: null,
              proposal_id: existing.value.id,
            };
        }
        const history = yield* loadHistory(row);
        const exchange = projectSession(history).find(
          (candidate) => candidate.exchange_id === exchangeId,
        );
        if (exchange === undefined)
          return yield* new NotFound({ detail: "Exchange not found in session" });
        if (!isPublished(exchange)) {
          return yield* new BadRequest({
            detail: "Only completed or stopped answers can be promoted",
          });
        }
        if (exchange.answer.trim().length === 0)
          return yield* new BadRequest({ detail: "Exchange has no answer yet" });
        const source = yield* sourceDocuments.admit(vaultId, sourceId, dest);
        if (role === "owner") {
          const result = yield* ingest.ingestSessionExchange(
            vaultId,
            source,
            sessionId,
            exchange,
            history.header.origin,
          );
          return {
            mode: "ingested" as const,
            path: result.file_path,
            title: null,
            document_id: result.id,
            proposal_id: null,
          };
        }
        const proposal = yield* proposals.createRendered(vaultId, source, userId, {
          contentType: "session",
          title: null,
          author: null,
          rendered: identifySourceMarkdown(
            buildSessionExchangeDocument(sessionId, exchange, history.header.origin),
            sourceId,
          ),
        });
        return {
          mode: "proposed" as const,
          path: source.filePath,
          title: null,
          document_id: null,
          proposal_id: proposal.id,
        };
      }),
    listSessions: ({ userId, vaultId }, params) =>
      Effect.gen(function* () {
        const where = and(eq(sessions.vaultId, vaultId), eq(sessions.userId, userId));
        const counts = yield* db.query((d) =>
          d
            .select({ total: sql<number>`count(*)` })
            .from(sessions)
            .where(where),
        );
        const rows = yield* db.query((d) =>
          d
            .select()
            .from(sessions)
            .where(where)
            .orderBy(desc(sessions.updatedAt))
            .limit(params.limit)
            .offset(params.offset),
        );
        const overview = yield* originTitles(userId, vaultId, rows);
        return pageEnvelope(rows.map(overview), params, yield* oneTotal(counts));
      }),
    listAccountSessions: (userId, params) =>
      Effect.gen(function* () {
        const keyVaults = yield* credentialVaultIds;
        const term = params.search?.trim() ?? "";
        const owned = and(
          eq(sessions.userId, userId),
          keyVaults === null ? undefined : inArray(sessions.vaultId, [...keyVaults]),
          term === ""
            ? undefined
            : or(
                containsText(sessions.query, term),
                containsText(sessions.title, term),
                containsText(sql`${sessions.origin}->'passage'->>'quote'`, term),
              ),
        );
        const counts = yield* db.query((d) =>
          d
            .select({ total: sql<number>`count(*)` })
            .from(sessions)
            .where(owned),
        );
        const sessionRows = yield* db.query((d) =>
          d
            .select()
            .from(sessions)
            .where(owned)
            .orderBy(desc(sessions.updatedAt), desc(sessions.id))
            .limit(params.limit)
            .offset(params.offset),
        );
        const vaultNames = new Map<Uuid, string>();
        for (const vaultId of new Set(sessionRows.map((row) => row.vaultId))) {
          const file = yield* vaultFiles.find(vaultId);
          if (Option.isNone(file)) continue;
          const [vault] = yield* file.value.query((d) =>
            d.select({ name: vaults.name }).from(vaults).where(eq(vaults.id, vaultId)),
          );
          if (vault !== undefined) vaultNames.set(vaultId, vault.name);
        }
        const rows = sessionRows.map((session) => ({
          session,
          vaultName: vaultNames.get(session.vaultId) ?? null,
        }));
        const answers = yield* db.query((d) =>
          d
            .select({ sessionId: replies.sessionId, answer: replies.answer })
            .from(replies)
            .where(
              and(
                inArray(
                  replies.sessionId,
                  rows.map((row) => row.session.id),
                ),
                inArray(replies.status, ["completed", "stopped"]),
                sql`${replies.answer} <> ''`,
              ),
            )
            .orderBy(asc(replies.createdAt), asc(replies.id)),
        );
        const excerpts = new Map<SessionId, string>();
        for (const { sessionId, answer } of answers)
          if (!excerpts.has(sessionId)) excerpts.set(sessionId, openingSentence(answer));
        const overviews = new Map<Uuid, (row: SessionRow) => SessionOverview>();
        for (const vaultId of new Set(rows.map((row) => row.session.vaultId)))
          overviews.set(
            vaultId,
            yield* originTitles(
              userId,
              vaultId,
              rows.flatMap((row) => (row.session.vaultId === vaultId ? [row.session] : [])),
            ),
          );
        return pageEnvelope(
          rows.flatMap(({ session, vaultName }) => {
            const overview = overviews.get(session.vaultId);
            return overview === undefined
              ? []
              : [
                  {
                    ...overview(session),
                    vault_id: session.vaultId,
                    vault_name: vaultName,
                    answer_excerpt: excerpts.get(session.id) || null,
                  },
                ];
          }),
          params,
          yield* oneTotal(counts),
        );
      }),
    deleteConversation: (userId, sessionId) =>
      Effect.gen(function* () {
        const limited = yield* credentialVaults;
        const removed = yield* db.transaction((tx) =>
          Effect.gen(function* () {
            const [root] = yield* tx
              .select({ id: sessions.id, vaultId: sessions.vaultId })
              .from(sessions)
              .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)));
            if (root === undefined) return yield* new NotFound({ detail: "Session not found" });
            if (
              Option.isSome(limited) &&
              limited.value.ids !== null &&
              !limited.value.ids.includes(root.vaultId)
            )
              return yield* new Forbidden({
                detail: `${limited.value.name} can't reach this vault.`,
              });
            const ids = [root.id];
            for (let frontier = ids; frontier.length > 0;) {
              const notes = yield* tx
                .select({ id: sessions.id })
                .from(sessions)
                .where(
                  and(
                    eq(sessions.userId, userId),
                    sql`${sessions.origin}->>'kind' = 'answer'`,
                    inArray(sql`${sessions.origin}->>'session_id'`, frontier),
                  ),
                );
              frontier = notes.map((note) => note.id).filter((id) => !ids.includes(id));
              ids.push(...frontier);
            }
            const live = yield* tx
              .select({ id: replies.id })
              .from(replies)
              .where(
                and(
                  inArray(replies.sessionId, ids),
                  inArray(replies.status, SessionActivity.fields.status.literals),
                ),
              )
              .limit(1);
            if (live.length > 0)
              return yield* new Conflict({
                detail: "Stop the reply in progress before deleting this conversation",
              });
            yield* discardSessionShares(tx, ids);
            yield* deleteSessions(tx, ids);
            return ids;
          }),
        );
        yield* Effect.forEach(
          removed,
          (id) => storage.deletePath(userOwner(userId), historyPath(id)),
          { concurrency: SMALL_FAN_OUT, discard: true },
        );
      }),
    listSessionsByOrigin: ({ userId, vaultId }, docPath) =>
      Effect.gen(function* () {
        const rows = yield* db.query((d) =>
          d
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.vaultId, vaultId),
                eq(sessions.userId, userId),
                sql`${sessions.origin}->>'doc_path' = ${docPath}`,
              ),
            )
            .orderBy(asc(sessions.createdAt)),
        );
        const overview = yield* originTitles(userId, vaultId, rows);
        const details = yield* Effect.forEach(rows, (row) => sessionDetail(row, overview(row)), {
          concurrency: SMALL_FAN_OUT,
        });
        yield* confirmAccess(
          userId,
          vaultId,
          rows.map((row) => row.id),
        );
        return details;
      }),
    readSession: (userId, vaultId, sessionId) =>
      Effect.gen(function* () {
        const { row, member } = yield* readableSession(userId, vaultId, sessionId);
        const content = yield* readContent(row);
        const children = yield* db.query((d) =>
          d
            .select()
            .from(sessions)
            .where(
              and(
                eq(sessions.vaultId, vaultId),
                eq(sessions.userId, userId),
                sql`${sessions.origin}->>'kind' = 'answer'`,
                sql`${sessions.origin}->>'session_id' = ${sessionId}`,
              ),
            )
            .orderBy(asc(sessions.createdAt)),
        );
        const overview = yield* originTitles(userId, vaultId, [row, ...children]);
        const threads = yield* Effect.forEach(
          children,
          (child) => sessionDetail(child, overview(child)),
          { concurrency: SMALL_FAN_OUT },
        );
        yield* confirmAccess(
          userId,
          vaultId,
          [sessionId, ...children.map((child) => child.id)],
          member,
        );
        return {
          availability: "available" as const,
          session: overview(row),
          ...content,
          threads,
        };
      }),
    readPublication,
  } satisfies SessionsServiceShape;
});

export const SessionsServiceLive = Layer.effect(SessionsService, makeSessions);
