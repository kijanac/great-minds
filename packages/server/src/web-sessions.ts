import { randomUUID } from "node:crypto";

import { AccountDatabase, users, webSessions } from "@great-minds/database";
import {
  Forbidden,
  NotFound,
  Unauthorized,
  Uuid,
  type AuthContext,
  type Email,
  type WebSessions,
} from "@great-minds/domain";
import { and, desc, eq, isNull, lt, ne, or } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { HttpEffect, type HttpServerRequest, HttpServerResponse } from "effect/http";

import { backgroundLoop } from "./background-loop.ts";
import { ClockService } from "./clock.ts";
import { AppConfig } from "./config.ts";
import { generateSecret, sha256Hex } from "./crypto.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export const sessionPolicy = {
  lifetimeMs: 30 * DAY_MS,
  idleMs: 14 * DAY_MS,
  confirmationMs: 10 * 60 * 1000,
  lastUsedResolutionMs: 60 * 1000,
} as const;

export const sessionCookieName = (publicWebUrl: URL) =>
  publicWebUrl.protocol === "https:" ? "__Host-gm_session" : "gm_session";

const cookieOptions = (publicWebUrl: URL) => ({
  httpOnly: true,
  secure: publicWebUrl.protocol === "https:",
  sameSite: "lax" as const,
  path: "/",
});

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const crossSiteRefusal = (
  request: HttpServerRequest.HttpServerRequest,
  publicWebUrl: URL,
): Forbidden | undefined => {
  if (SAFE_METHODS.has(request.method)) return undefined;
  const site = request.headers["sec-fetch-site"];
  const origin = request.headers["origin"];
  const allowed =
    site !== undefined
      ? site === "same-origin" || site === "none"
      : origin === undefined || origin === publicWebUrl.origin;
  return allowed
    ? undefined
    : new Forbidden({ detail: "This request didn't come from Great Minds, so it was refused." });
};

export const browserLabel = (userAgent: string | undefined) => {
  const agent = userAgent ?? "";
  const browser = agent.includes("Edg/")
    ? "Edge"
    : agent.includes("Firefox/")
      ? "Firefox"
      : agent.includes("Chrome/") || agent.includes("CriOS/")
        ? "Chrome"
        : agent.includes("Safari/")
          ? "Safari"
          : "A browser";
  const os = /iPhone|iPad/.test(agent)
    ? "iOS"
    : agent.includes("Mac OS")
      ? "macOS"
      : agent.includes("Windows")
        ? "Windows"
        : agent.includes("Android")
          ? "Android"
          : agent.includes("Linux")
            ? "Linux"
            : null;
  return os === null ? browser : `${browser} on ${os}`;
};

type WebSessionServiceShape = {
  readonly create: (userId: Uuid, browser: string) => Effect.Effect<string, Unauthorized>;
  readonly authenticate: (token: string) => Effect.Effect<AuthContext, Unauthorized>;
  readonly list: (userId: Uuid, current: Uuid | null) => Effect.Effect<WebSessions>;
  readonly end: (sessionId: Uuid) => Effect.Effect<void>;
  readonly revoke: (
    userId: Uuid,
    current: Uuid | null,
    sessionId: Uuid,
  ) => Effect.Effect<void, Forbidden | NotFound>;
  readonly revokeOthers: (userId: Uuid, current: Uuid | null) => Effect.Effect<void, Forbidden>;
  readonly confirm: (sessionId: Uuid) => Effect.Effect<void>;
  readonly owner: (sessionId: Uuid) => Effect.Effect<Uuid | null>;
  readonly endAll: (userId: Uuid) => Effect.Effect<void>;
  readonly purgeOnce: () => Effect.Effect<number>;
  readonly setCookie: (
    token: string,
  ) => Effect.Effect<void, never, HttpServerRequest.HttpServerRequest>;
  readonly clearCookie: Effect.Effect<void, never, HttpServerRequest.HttpServerRequest>;
};

export class WebSessionService extends Context.Service<WebSessionService, WebSessionServiceShape>()(
  "@great-minds/server/WebSessionService",
) {}

const notConfirmed = () => new Forbidden({ detail: "Confirm it's you first." });

export const WebSessionServiceLive = Layer.effect(
  WebSessionService,
  Effect.gen(function* () {
    const db = yield* AccountDatabase;
    const clock = yield* ClockService;
    const config = yield* AppConfig;
    const cookieName = sessionCookieName(config.publicWebUrl);
    const options = cookieOptions(config.publicWebUrl);

    const isLive = (row: { readonly lastUsedAt: Date; readonly expiresAt: Date }, now: Date) =>
      row.expiresAt.getTime() > now.getTime() &&
      row.lastUsedAt.getTime() + sessionPolicy.idleMs > now.getTime();

    const confirmedSession = (userId: Uuid, current: Uuid | null) =>
      Effect.gen(function* () {
        if (current === null) return yield* notConfirmed();
        const now = yield* clock.now;
        const rows = yield* db
          .query((d) =>
            d
              .select({ confirmedAt: webSessions.confirmedAt })
              .from(webSessions)
              .where(and(eq(webSessions.id, current), eq(webSessions.userId, userId))),
          )
          .pipe(Effect.orDie);
        const confirmedAt = rows[0]?.confirmedAt;
        if (
          confirmedAt === undefined ||
          confirmedAt.getTime() + sessionPolicy.confirmationMs <= now.getTime()
        )
          return yield* notConfirmed();
        return current;
      });

    return {
      create: (userId, browser) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const token = yield* generateSecret;
          yield* db.transaction((tx) =>
            Effect.gen(function* () {
              const active = yield* tx
                .select({ id: users.id })
                .from(users)
                .where(and(eq(users.id, userId), isNull(users.deletedAt)));
              if (active[0] === undefined)
                return yield* new Unauthorized({ detail: "This account is being deleted" });
              yield* tx.insert(webSessions).values({
                id: Uuid.make(randomUUID(), { disableChecks: true }),
                userId,
                tokenHash: sha256Hex(token),
                browser,
                createdAt: now,
                lastUsedAt: now,
                confirmedAt: now,
                expiresAt: new Date(now.getTime() + sessionPolicy.lifetimeMs),
              });
            }),
          );
          return token;
        }),
      authenticate: (token) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const rows = yield* db
            .query((d) =>
              d
                .select({
                  id: webSessions.id,
                  lastUsedAt: webSessions.lastUsedAt,
                  expiresAt: webSessions.expiresAt,
                  userId: users.id,
                  email: users.email,
                  sponsored: users.sponsored,
                })
                .from(webSessions)
                .innerJoin(users, eq(users.id, webSessions.userId))
                .where(and(eq(webSessions.tokenHash, sha256Hex(token)), isNull(users.deletedAt)))
                .limit(1),
            )
            .pipe(Effect.orDie);
          const session = rows[0];
          if (session === undefined || !isLive(session, now))
            return yield* new Unauthorized({ detail: "Your session has ended. Sign in again." });
          if (now.getTime() - session.lastUsedAt.getTime() > sessionPolicy.lastUsedResolutionMs)
            yield* db
              .write((d) =>
                d
                  .update(webSessions)
                  .set({ lastUsedAt: now })
                  .where(eq(webSessions.id, session.id)),
              )
              .pipe(Effect.orDie);
          return {
            user_id: session.userId,
            email: session.email as Email | null,
            credential_kind: "session",
            sponsored: session.sponsored,
            key_id: null,
            session_id: session.id,
            scope: null,
          };
        }),
      list: (userId, current) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const rows = yield* db
            .query((d) =>
              d
                .select()
                .from(webSessions)
                .where(eq(webSessions.userId, userId))
                .orderBy(desc(webSessions.lastUsedAt)),
            )
            .pipe(Effect.orDie);
          const live = rows.filter((row) => isLive(row, now));
          const confirmedAt = live.find((row) => row.id === current)?.confirmedAt;
          return {
            sessions: live.map((row) => ({
              id: row.id,
              browser: row.browser,
              created_at: row.createdAt,
              last_used_at: row.lastUsedAt,
              current: row.id === current,
            })),
            confirmed_until:
              confirmedAt === undefined
                ? null
                : new Date(confirmedAt.getTime() + sessionPolicy.confirmationMs),
          };
        }),
      end: (sessionId) =>
        db
          .write((d) => d.delete(webSessions).where(eq(webSessions.id, sessionId)))
          .pipe(Effect.asVoid, Effect.orDie),
      revoke: (userId, current, sessionId) =>
        Effect.gen(function* () {
          if (sessionId !== current) yield* confirmedSession(userId, current);
          const deleted = yield* db
            .write((d) =>
              d
                .delete(webSessions)
                .where(and(eq(webSessions.id, sessionId), eq(webSessions.userId, userId)))
                .returning({ id: webSessions.id }),
            )
            .pipe(Effect.orDie);
          if (deleted[0] === undefined)
            return yield* new NotFound({ detail: "That browser is already signed out." });
        }),
      revokeOthers: (userId, current) =>
        Effect.gen(function* () {
          const kept = yield* confirmedSession(userId, current);
          yield* db
            .write((d) =>
              d
                .delete(webSessions)
                .where(and(eq(webSessions.userId, userId), ne(webSessions.id, kept))),
            )
            .pipe(Effect.orDie);
        }),
      owner: (sessionId) =>
        db
          .query((d) =>
            d
              .select({ userId: webSessions.userId })
              .from(webSessions)
              .where(eq(webSessions.id, sessionId))
              .limit(1),
          )
          .pipe(
            Effect.map((rows) => rows[0]?.userId ?? null),
            Effect.orDie,
          ),
      endAll: (userId) =>
        db
          .write((d) => d.delete(webSessions).where(eq(webSessions.userId, userId)))
          .pipe(Effect.asVoid, Effect.orDie),
      confirm: (sessionId) =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          yield* db
            .write((d) =>
              d.update(webSessions).set({ confirmedAt: now }).where(eq(webSessions.id, sessionId)),
            )
            .pipe(Effect.orDie);
        }),
      purgeOnce: () =>
        Effect.gen(function* () {
          const now = yield* clock.now;
          const purged = yield* db.write((d) =>
            d
              .delete(webSessions)
              .where(
                or(
                  lt(webSessions.expiresAt, now),
                  lt(webSessions.lastUsedAt, new Date(now.getTime() - sessionPolicy.idleMs)),
                ),
              )
              .returning({ id: webSessions.id }),
          );
          return purged.length;
        }).pipe(Effect.orDie),
      setCookie: (token) =>
        HttpEffect.appendPreResponseHandler((_request, response) =>
          HttpServerResponse.setCookie(response, cookieName, token, {
            ...options,
            maxAge: `${sessionPolicy.lifetimeMs} millis`,
          }).pipe(Effect.orDie),
        ),
      clearCookie: HttpEffect.appendPreResponseHandler((_request, response) =>
        HttpServerResponse.expireCookie(response, cookieName, options).pipe(Effect.orDie),
      ),
    } satisfies WebSessionServiceShape;
  }),
);

export const WebSessionRetentionLoopLive = Layer.effectDiscard(
  Effect.flatMap(WebSessionService, (sessions) =>
    backgroundLoop({
      failureEvent: "auth.web_session_retention_failed",
      interval: "1 hour",
      tick: sessions.purgeOnce(),
    }),
  ),
);
