import { AccountDatabase, oidcIdentities, serverAdmins, users } from "@great-minds/database";
import {
  type AccessDecision,
  type AccessEntry,
  type AccessRole,
  causeFields,
  Email,
  errorDetails,
  Forbidden,
  newUuid,
  NotFound,
  unlessInterrupted,
  Uuid,
  Validation,
} from "@great-minds/domain";
import { and, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Cause, Context, DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as client from "openid-client";

import { AuthService } from "./auth.ts";
import { reconcilerLoop } from "../platform/durable-operation.ts";
import { AppConfig, type OidcProvider } from "../platform/config.ts";
import { derive, seal, unseal } from "../platform/crypto.ts";
import { OAuth } from "./oauth.ts";
import { browserLabel, sessionCookieName, WebSessionService } from "./web-sessions.ts";
import { logInfo, logWarn } from "../platform/logging.ts";

const PATH = "/v1/auth/oidc";
const PENDING_COOKIE = "gm_oidc";
const PENDING_MS = 10 * 60 * 1000;
const CONFIRM_MAX_AGE_SECONDS = 600;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const Pending = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  verifier: Schema.String,
  next: Schema.String,
  confirm: Schema.NullOr(Uuid),
  at: Schema.Number,
});
const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(Pending));
const decodeEmail = Schema.decodeUnknownOption(Email);

const safeNext = (value: string | null) =>
  value !== null && value.startsWith("/") && !value.startsWith("//") ? value : "/";

type OidcShape = {
  readonly routes: Layer.Layer<never, never, HttpRouter.HttpRouter>;
  readonly list: (adminId: Uuid) => Effect.Effect<readonly AccessEntry[], Forbidden>;
  readonly decide: (
    adminId: Uuid,
    id: Uuid,
    access: AccessDecision["access"],
  ) => Effect.Effect<void, Forbidden | NotFound>;
  readonly setRole: (
    adminId: Uuid,
    id: Uuid,
    role: AccessRole,
  ) => Effect.Effect<void, Forbidden | NotFound | Validation>;
  readonly recheckAll: Effect.Effect<number>;
};

export class Oidc extends Context.Service<Oidc, OidcShape>()("@great-minds/server/Oidc") {}

export const OidcLive = Layer.effect(
  Oidc,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const db = yield* AccountDatabase;
    const auth = yield* AuthService;
    const sessions = yield* WebSessionService;
    const oauth = yield* OAuth;
    const key = derive(config.jwtSecret, "great-minds/oidc-pending");
    const redirectUri = new URL(`${PATH}/callback`, config.publicWebUrl).href;
    const sessionCookie = sessionCookieName(config.publicWebUrl);
    const cookieOptions = {
      httpOnly: true,
      secure: config.publicWebUrl.protocol === "https:",
      sameSite: "lax" as const,
      path: PATH,
    };

    const requireAdmin = (userId: Uuid) =>
      Effect.flatMap(auth.isAdmin(userId), (admin) =>
        admin
          ? Effect.void
          : Effect.fail(new Forbidden({ detail: "Only this server's admins can manage access." })),
      );

    const removeAccess = (userId: Uuid) =>
      Effect.gen(function* () {
        yield* auth.setAdmin(userId, false);
        yield* sessions.endAll(userId);
        for (const apiKey of yield* auth.listApiKeys(userId))
          yield* auth
            .revokeApiKey(userId, apiKey.id)
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        for (const connection of yield* oauth.connections(userId))
          yield* oauth
            .revoke(userId, connection.grant_id)
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
      });

    const list = (adminId: Uuid) =>
      Effect.gen(function* () {
        yield* requireAdmin(adminId);
        const rows = yield* db
          .query((d) =>
            d
              .select({ identity: oidcIdentities, admin: serverAdmins.userId })
              .from(oidcIdentities)
              .leftJoin(serverAdmins, eq(serverAdmins.userId, oidcIdentities.userId))
              .orderBy(
                desc(sql`${oidcIdentities.access} = 'pending'`),
                desc(oidcIdentities.requestedAt),
              ),
          )
          .pipe(Effect.orDie);
        return rows.flatMap(({ identity, admin }): AccessEntry[] =>
          identity.access === "denied"
            ? []
            : [
                {
                  id: identity.id,
                  user_id: identity.userId,
                  name: identity.name,
                  email: identity.email,
                  access: identity.access,
                  admin: admin !== null,
                  requested_at: identity.requestedAt,
                  decided_at: identity.decidedAt,
                },
              ],
        );
      });

    const decide = (adminId: Uuid, id: Uuid, access: AccessDecision["access"]) =>
      Effect.gen(function* () {
        yield* requireAdmin(adminId);
        const [row] = yield* db
          .query((d) => d.select().from(oidcIdentities).where(eq(oidcIdentities.id, id)).limit(1))
          .pipe(Effect.orDie);
        if (row === undefined) return yield* new NotFound({ detail: "No such person" });
        if (access === "denied" && row.userId === adminId)
          return yield* new Forbidden({ detail: "You can't remove your own access." });
        yield* db
          .write((d) =>
            d
              .update(oidcIdentities)
              .set({ access, decidedAt: sql`now()`, decidedBy: adminId })
              .where(eq(oidcIdentities.id, id)),
          )
          .pipe(Effect.orDie);
        if (row.userId === null) return;
        if (access === "denied") yield* removeAccess(row.userId);
        else yield* auth.setSponsored(row.userId, true);
      });

    const setRole = (adminId: Uuid, id: Uuid, role: AccessRole) =>
      Effect.gen(function* () {
        yield* requireAdmin(adminId);
        const [row] = yield* db
          .query((d) => d.select().from(oidcIdentities).where(eq(oidcIdentities.id, id)).limit(1))
          .pipe(Effect.orDie);
        if (row === undefined) return yield* new NotFound({ detail: "No such person" });
        if (row.access !== "granted" || row.userId === null)
          return yield* new Validation({
            detail: "They need to be approved and to have signed in once first.",
          });
        if (!role.admin && row.userId === adminId)
          return yield* new Forbidden({ detail: "You can't remove your own admin role." });
        yield* auth.setAdmin(row.userId, role.admin);
      });

    if (!config.signInMethods.has("oidc") || Option.isNone(config.oidc))
      return {
        routes: Layer.empty,
        list,
        decide,
        setRole,
        recheckAll: Effect.succeed(0),
      } satisfies OidcShape;
    const provider: OidcProvider = config.oidc.value;
    const issuer = provider.issuer.href;
    const tokenKey = derive(config.jwtSecret, "great-minds/oidc-refresh-tokens");
    const scope = ["openid", "profile", "email", ...provider.scopes].join(" ");

    let discovered: client.Configuration | undefined;
    const configuration = Effect.suspend(() =>
      discovered !== undefined
        ? Effect.succeed(discovered)
        : Effect.tryPromise({
            try: () =>
              client.discovery(
                provider.issuer,
                provider.clientId,
                undefined,
                client.ClientSecretPost(Redacted.value(provider.clientSecret)),
                LOOPBACK.has(provider.issuer.hostname)
                  ? { execute: [client.allowInsecureRequests] }
                  : undefined,
              ),
            catch: (cause) => cause,
          }).pipe(Effect.tap((found) => Effect.sync(() => (discovered = found)))),
    );

    const page = (path: string) => new URL(path, config.publicWebUrl).href;

    const callbackUrl = (requestUrl: string) => {
      const url = new URL(redirectUri);
      url.search = new URL(requestUrl, config.publicWebUrl).search;
      return url;
    };

    const finish = (location: string) =>
      HttpServerResponse.expireCookie(
        HttpServerResponse.redirect(location, { status: 303 }),
        PENDING_COOKIE,
        cookieOptions,
      ).pipe(Effect.orDie);

    const refused = (reason: string, cause?: Cause.Cause<unknown>) =>
      Effect.andThen(
        logWarn("auth.oidc_sign_in_refused", {
          reason,
          ...(cause === undefined ? {} : causeFields(cause)),
        }),
        finish(page("/login?error=oidc")),
      );

    const start = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, config.publicWebUrl);
      const next = safeNext(url.searchParams.get("next"));
      const confirming = url.searchParams.get("confirm") === "1";
      const token = request.cookies[sessionCookie] ?? "";
      const confirm = confirming
        ? yield* sessions.authenticate(token).pipe(
            Effect.map((current) => current.session_id),
            Effect.catchTag("Unauthorized", () => Effect.succeed(null)),
          )
        : null;
      if (confirming && confirm === null) return yield* finish(page("/login"));
      const oidc = yield* configuration;
      const verifier = client.randomPKCECodeVerifier();
      const state = client.randomState();
      const nonce = client.randomNonce();
      const challenge = yield* Effect.promise(() => client.calculatePKCECodeChallenge(verifier));
      const target = client.buildAuthorizationUrl(oidc, {
        redirect_uri: redirectUri,
        scope,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        nonce,
        ...(confirm === null ? {} : { prompt: "login", max_age: "0" }),
      });
      const now = yield* DateTime.nowAsDate;
      const pending = seal(
        key,
        JSON.stringify({ state, nonce, verifier, next, confirm, at: now.getTime() }),
      );
      return yield* HttpServerResponse.setCookie(
        HttpServerResponse.redirect(target, { status: 303 }),
        PENDING_COOKIE,
        pending,
        { ...cookieOptions, maxAge: `${PENDING_MS} millis` },
      ).pipe(Effect.orDie);
    }).pipe(Effect.catchCause(unlessInterrupted((cause) => refused("start_failed", cause))));

    const identityOf = (subject: string) =>
      db.query((d) =>
        d
          .select()
          .from(oidcIdentities)
          .where(and(eq(oidcIdentities.issuer, issuer), eq(oidcIdentities.subject, subject)))
          .limit(1),
      );

    const identityFor = (subject: string, email: Email | null, name: string | null) =>
      Effect.gen(function* () {
        const [known] = yield* identityOf(subject);
        if (known !== undefined) {
          const [updated] = yield* db.write((d) =>
            d
              .update(oidcIdentities)
              .set({
                email: email ?? known.email,
                name: name ?? known.name,
                ...(known.access === "denied"
                  ? { access: "pending", requestedAt: sql`now()`, decidedAt: null, decidedBy: null }
                  : {}),
              })
              .where(eq(oidcIdentities.id, known.id))
              .returning(),
          );
          return updated ?? known;
        }
        const [matched] =
          email === null
            ? []
            : yield* db.query((d) =>
                d
                  .select({ id: users.id })
                  .from(users)
                  .leftJoin(oidcIdentities, eq(oidcIdentities.userId, users.id))
                  .where(
                    and(eq(users.email, email), isNull(users.deletedAt), isNull(oidcIdentities.id)),
                  )
                  .limit(1),
              );
        const [created] = yield* db.write((d) =>
          d
            .insert(oidcIdentities)
            .values({
              id: newUuid(),
              issuer,
              subject,
              userId: matched?.id ?? null,
              email,
              name,
              access: matched === undefined ? "pending" : "granted",
              requestedAt: sql`now()`,
              decidedAt: matched === undefined ? null : sql`now()`,
            })
            .onConflictDoNothing()
            .returning(),
        );
        if (created !== undefined) return created;
        const [raced] = yield* identityOf(subject);
        if (raced === undefined) return yield* Effect.die(new Error("oidc identity insert lost"));
        return raced;
      }).pipe(Effect.orDie);

    const userFor = (identity: typeof oidcIdentities.$inferSelect) =>
      Effect.gen(function* () {
        if (identity.userId !== null) return identity.userId;
        const email = identity.email === null ? Option.none() : decodeEmail(identity.email);
        const existing = Option.isSome(email) ? yield* auth.findUser(email.value) : Option.none();
        const taken = Option.isSome(existing)
          ? (yield* db
              .query((d) =>
                d
                  .select({ id: oidcIdentities.id })
                  .from(oidcIdentities)
                  .where(eq(oidcIdentities.userId, existing.value))
                  .limit(1),
              )
              .pipe(Effect.orDie)).length > 0
          : false;
        const userId =
          Option.isSome(email) && !taken
            ? yield* auth.ensureUser(email.value)
            : yield* auth.createUser;
        const [linked] = yield* db
          .write((d) =>
            d
              .update(oidcIdentities)
              .set({ userId })
              .where(and(eq(oidcIdentities.id, identity.id), isNull(oidcIdentities.userId)))
              .returning({ userId: oidcIdentities.userId }),
          )
          .pipe(Effect.orDie);
        if (linked?.userId != null) {
          yield* auth.setSponsored(linked.userId, true);
          return linked.userId;
        }
        const [current] = yield* db
          .query((d) =>
            d
              .select({ userId: oidcIdentities.userId })
              .from(oidcIdentities)
              .where(eq(oidcIdentities.id, identity.id)),
          )
          .pipe(Effect.orDie);
        return current?.userId ?? userId;
      });

    const callback = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const now = yield* DateTime.nowAsDate;
      const sealed = request.cookies[PENDING_COOKIE];
      const pending = Option.fromUndefinedOr(sealed).pipe(
        Option.flatMap((cookie) => unseal(key, cookie)),
        Option.flatMap(decodePending),
      );
      if (Option.isNone(pending) || now.getTime() - pending.value.at > PENDING_MS)
        return yield* refused("no_pending_sign_in");
      const { state, nonce, verifier, next, confirm } = pending.value;
      const oidc = yield* configuration;
      const tokens = yield* Effect.tryPromise({
        try: () =>
          client.authorizationCodeGrant(oidc, callbackUrl(request.url), {
            pkceCodeVerifier: verifier,
            expectedState: state,
            expectedNonce: nonce,
            idTokenExpected: true,
            ...(confirm === null ? {} : { maxAge: CONFIRM_MAX_AGE_SECONDS }),
          }),
        catch: (cause) => cause,
      });
      const claims = tokens.claims();
      if (claims === undefined) return yield* refused("no_id_token");
      const email =
        claims.email_verified === true && typeof claims.email === "string"
          ? Option.getOrNull(decodeEmail(claims.email.trim().toLowerCase()))
          : null;
      const name =
        typeof claims.name === "string" && claims.name.trim() !== "" ? claims.name.trim() : null;
      const identity = yield* identityFor(claims.sub, email, name);
      if (identity.access !== "granted")
        return yield* finish(page(`/login?access=${identity.access}`));
      const userId = yield* userFor(identity);
      const refreshToken = tokens.refresh_token;
      if (Option.isSome(provider.recheck) && refreshToken !== undefined)
        yield* db
          .write((d) =>
            d
              .update(oidcIdentities)
              .set({ refreshToken: seal(tokenKey, refreshToken), checkedAt: sql`now()` })
              .where(eq(oidcIdentities.id, identity.id)),
          )
          .pipe(Effect.orDie);
      if (confirm !== null) {
        const current = yield* sessions.owner(confirm);
        if (current !== userId) return yield* refused("confirmed_other_account");
        yield* sessions.confirm(confirm);
        return yield* finish(page(next));
      }
      const token = yield* sessions.create(userId, browserLabel(request.headers["user-agent"]));
      yield* sessions.setCookie(token);
      yield* logInfo("auth.oidc_signed_in", { user_id: userId });
      return yield* finish(page(next));
    }).pipe(Effect.catchCause(unlessInterrupted((cause) => refused("callback_failed", cause))));

    const cutOff = (row: typeof oidcIdentities.$inferSelect, reason: string) =>
      Effect.gen(function* () {
        yield* db
          .write((d) =>
            d
              .update(oidcIdentities)
              .set({ access: "denied", decidedAt: sql`now()`, decidedBy: null, refreshToken: null })
              .where(eq(oidcIdentities.id, row.id)),
          )
          .pipe(Effect.orDie);
        if (row.userId !== null) yield* removeAccess(row.userId);
        yield* logInfo("auth.oidc_access_ended", { identity_id: row.id, reason });
      });

    const recheckOne = (
      check: { readonly url: URL },
      row: typeof oidcIdentities.$inferSelect & { readonly refreshToken: string },
    ) =>
      Effect.gen(function* () {
        const oidc = yield* configuration;
        const refreshed = yield* Effect.result(
          Option.match(unseal(tokenKey, row.refreshToken), {
            onNone: () =>
              Effect.fail<unknown>(new Error("the saved refresh token cannot be opened")),
            onSome: (token) =>
              Effect.tryPromise({
                try: () => client.refreshTokenGrant(oidc, token),
                catch: (cause): unknown => cause,
              }),
          }),
        );
        if (refreshed._tag === "Failure") {
          const failure = refreshed.failure;
          if (failure instanceof client.ResponseBodyError && failure.error === "invalid_grant")
            return yield* cutOff(row, "refresh_refused");
          return yield* logWarn("auth.oidc_recheck_unavailable", {
            identity_id: row.id,
            error: String(failure),
          });
        }
        const tokens = refreshed.success;
        const refreshToken = tokens.refresh_token;
        if (refreshToken !== undefined)
          yield* db
            .write((d) =>
              d
                .update(oidcIdentities)
                .set({ refreshToken: seal(tokenKey, refreshToken) })
                .where(eq(oidcIdentities.id, row.id)),
            )
            .pipe(Effect.orDie);
        const response = yield* Effect.result(
          Effect.tryPromise({
            try: () => client.fetchProtectedResource(oidc, tokens.access_token, check.url, "GET"),
            catch: (cause) => cause,
          }),
        );
        if (response._tag === "Failure")
          return yield* logWarn("auth.oidc_recheck_unavailable", {
            identity_id: row.id,
            error: String(response.failure),
          });
        const status = response.success.status;
        if (status === 401 || status === 403) return yield* cutOff(row, `recheck_${status}`);
        if (status < 200 || status >= 300)
          return yield* logWarn("auth.oidc_recheck_unavailable", {
            identity_id: row.id,
            error: `HTTP ${status}`,
          });
        yield* db
          .write((d) =>
            d
              .update(oidcIdentities)
              .set({ checkedAt: sql`now()` })
              .where(eq(oidcIdentities.id, row.id)),
          )
          .pipe(Effect.orDie);
      });

    const recheckAll = Option.match(provider.recheck, {
      onNone: () => Effect.succeed(0),
      onSome: (check) =>
        Effect.gen(function* () {
          const rows = yield* db
            .query((d) =>
              d
                .select()
                .from(oidcIdentities)
                .where(
                  and(eq(oidcIdentities.access, "granted"), isNotNull(oidcIdentities.refreshToken)),
                ),
            )
            .pipe(Effect.orDie);
          for (const row of rows)
            if (row.refreshToken !== null)
              yield* recheckOne(check, { ...row, refreshToken: row.refreshToken }).pipe(
                Effect.catch((error) =>
                  logWarn("auth.oidc_recheck_unavailable", {
                    identity_id: row.id,
                    error: errorDetails(error).message,
                  }),
                ),
              );
          return rows.length;
        }),
    });

    const routes = Layer.mergeAll(
      HttpRouter.add("GET", `${PATH}/start`, start),
      HttpRouter.add("GET", `${PATH}/callback`, callback),
    );
    return { routes, list, decide, setRole, recheckAll } satisfies OidcShape;
  }),
);

export const OidcRecheckLoopLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const oidc = yield* Oidc;
    const seconds = Option.flatMap(config.oidc, (provider) => provider.recheck).pipe(
      Option.map((check) => check.seconds),
    );
    if (Option.isNone(seconds) || !config.signInMethods.has("oidc")) return Layer.empty;
    return reconcilerLoop({
      failureEvent: "auth.oidc_recheck_failed",
      interval: `${seconds.value} seconds`,
      tick: oidc.recheckAll,
    });
  }),
);
