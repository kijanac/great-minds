import { generateKeyPairSync, randomUUID } from "node:crypto";

import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AccountDatabase,
  oauthConnections,
  oauthRecords,
  oauthSigningKeys,
  oidcIdentities,
  users,
} from "@great-minds/database";
import {
  type AuthContext,
  Forbidden,
  NotFound,
  type OAuthConnection,
  type OAuthDecision,
  type OAuthRequest,
  Unauthorized,
  Uuid,
} from "@great-minds/domain";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { Clock, Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import Provider, {
  type Adapter,
  type Client,
  errors,
  type KoaContextWithOIDC,
} from "oidc-provider";

import { reconcilerLoop } from "../platform/durable-operation.ts";
import { clientAddress } from "../platform/client-address.ts";
import { derive, seal, unseal } from "../platform/crypto.ts";
import { AppConfig } from "../platform/config.ts";
import { LAST_USED_RESOLUTION_MS, RECONCILE_EVERY } from "../platform/policy.ts";
import { logWarn } from "../platform/logging.ts";
import { accountIdentity, accountModelAccess, activeAccount } from "./user-state.ts";

const MOUNT = "/v1/oauth";
const API_PATH = "/v1";
const MCP_PATH = "/v1/mcp";
const SCOPES = ["read", "ask", "change"];
const OIDC_SCOPES = ["openid", "offline_access"];
const CLI_CLIENT = "gm-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const DAY = 24 * 60 * 60;
const UNUSED_LIMIT = 90 * DAY;
const RETENTION_HOURS = 1;
const COMPUTER_NAME_LIMIT = 100;

const STARTS_PER_ADDRESS = { limit: 30, windowMs: 60 * 60 * 1000 };
const LIMITED_PATHS = new Set(["/reg", "/device/auth"]);

const requestedScopes = (requested: unknown) => {
  const asked = new Set(String(requested ?? "").split(" "));
  return SCOPES.filter((scope) => scope === "read" || asked.has(scope));
};

// Reading is always granted. Asking and changing are granted only when the app requested them
// and the person switched them on.
const chosenScopes = (requested: unknown, decision: OAuthDecision) =>
  requestedScopes(requested).filter(
    (scope) =>
      scope === "read" ||
      (scope === "ask" && decision.can_ask === true) ||
      (scope === "change" && decision.can_change === true),
  );

const deviceFailures: Record<string, string> = {
  NotFoundError: "not_found",
  ExpiredError: "expired",
  AlreadyUsedError: "used",
};

type OAuthShape = {
  readonly resourceMetadataUrl: string;
  readonly routes: Layer.Layer<never, never, HttpRouter.HttpRouter>;
  readonly describe: (
    uid: string,
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<OAuthRequest, NotFound>;
  readonly decide: (
    uid: string,
    request: HttpServerRequest.HttpServerRequest,
    userId: Uuid,
    decision: OAuthDecision,
  ) => Effect.Effect<string, NotFound | Forbidden>;
  readonly authenticate: (
    token: string,
    use: "api" | "mcp",
  ) => Effect.Effect<AuthContext, Unauthorized>;
  readonly connections: (userId: Uuid) => Effect.Effect<readonly OAuthConnection[]>;
  readonly revoke: (userId: Uuid, grantId: string) => Effect.Effect<void, NotFound>;
  readonly purgeOnce: Effect.Effect<number>;
};

export class OAuth extends Context.Service<OAuth, OAuthShape>()("@great-minds/server/OAuth") {}

const SigningJwk = Schema.Record(Schema.String, Schema.Unknown);
const decodeJwk = Schema.decodeUnknownOption(Schema.fromJsonString(SigningJwk));
const decodePayload = Schema.decodeUnknownEffect(Schema.fromJsonString(SigningJwk));

const newSigningKey = () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { ...privateKey.export({ format: "jwk" }), kid: randomUUID(), alg: "RS256", use: "sig" };
};

const toNode = (request: HttpServerRequest.HttpServerRequest) => ({
  req: NodeHttpServerRequest.toIncomingMessage(request),
  res: NodeHttpServerRequest.toServerResponse(request),
});

export const OAuthLive = Layer.effect(
  OAuth,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const db = yield* AccountDatabase;
    const runtimeClock = yield* Clock.Clock;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const origin = config.publicWebUrl.origin;
    const issuer = `${origin}${MOUNT}`;
    const apiResource = `${origin}${API_PATH}`;
    const mcpResource = `${origin}${MCP_PATH}`;
    const resourceFor = (client: Client) =>
      client.clientId === CLI_CLIENT ? apiResource : mcpResource;
    const cliPage = (params: Record<string, string>) => {
      const url = new URL("/cli", config.publicWebUrl);
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      return url.href;
    };
    const sealingKey = derive(config.jwtSecret, "great-minds/oauth-signing-keys");

    const opened = (yield* db.query((d) => d.select().from(oauthSigningKeys)))
      .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .map((row) => ({
        kid: row.kid,
        jwk: Option.flatMap(unseal(sealingKey, row.sealedKey), decodeJwk),
      }));
    const unreadable = opened.filter((key) => Option.isNone(key.jwk)).map((key) => key.kid);
    if (unreadable.length > 0) {
      yield* logWarn("oauth.signing_keys_replaced", {
        reason: "sealed with a different JWT_SECRET",
        count: unreadable.length,
      });
      yield* db.write((d) =>
        d.delete(oauthSigningKeys).where(inArray(oauthSigningKeys.kid, unreadable)),
      );
    }
    const readable = opened.flatMap((key) => (Option.isSome(key.jwk) ? [key.jwk.value] : []));
    const keys =
      readable.length > 0
        ? readable
        : yield* Effect.gen(function* () {
            const jwk = newSigningKey();
            yield* db.write((d) =>
              d
                .insert(oauthSigningKeys)
                .values({ kid: jwk.kid, sealedKey: seal(sealingKey, JSON.stringify(jwk)) }),
            );
            return [jwk];
          });

    const expiryOf = (now: Date, expiresIn: number | undefined) =>
      expiresIn === undefined ? null : new Date(now.getTime() + expiresIn * 1000);

    const adapterFor = (model: string): Adapter => {
      const where = (column: "id" | "userCode" | "uid", value: string) =>
        and(eq(oauthRecords.model, model), eq(oauthRecords[column], value));
      const findWhere = (column: "id" | "userCode" | "uid", value: string) =>
        run(
          Effect.gen(function* () {
            const now = yield* DateTime.nowAsDate;
            const rows = yield* db.query((d) =>
              d
                .select({ payload: oauthRecords.payload, expiresAt: oauthRecords.expiresAt })
                .from(oauthRecords)
                .where(where(column, value))
                .limit(1),
            );
            const row = rows[0];
            if (row === undefined || (row.expiresAt !== null && row.expiresAt <= now))
              return undefined;
            return yield* decodePayload(row.payload).pipe(Effect.orDie);
          }),
        );
      return {
        upsert: (id, payload, expiresIn) =>
          run(
            Effect.gen(function* () {
              const row = {
                payload: JSON.stringify(payload),
                grantId: payload.grantId ?? null,
                userCode: payload.userCode ?? null,
                uid: payload.uid ?? null,
                expiresAt: expiryOf(yield* DateTime.nowAsDate, expiresIn),
              };
              yield* db.write((d) =>
                d
                  .insert(oauthRecords)
                  .values({ model, id, ...row })
                  .onConflictDoUpdate({ target: [oauthRecords.model, oauthRecords.id], set: row }),
              );
            }),
          ),
        find: (id) => findWhere("id", id),
        findByUserCode: (userCode) => findWhere("userCode", userCode),
        findByUid: (uid) => findWhere("uid", uid),
        consume: (id) =>
          run(
            Effect.gen(function* () {
              const now = Math.floor((yield* DateTime.nowAsDate).getTime() / 1000);
              yield* db.write((d) =>
                d
                  .update(oauthRecords)
                  .set({ payload: sql`json_set(${oauthRecords.payload}, '$.consumed', ${now})` })
                  .where(where("id", id)),
              );
            }),
          ),
        destroy: (id) =>
          run(db.write((d) => d.delete(oauthRecords).where(where("id", id)))).then(() => undefined),
        revokeByGrantId: (grantId) =>
          run(
            db.write((d) => d.delete(oauthRecords).where(eq(oauthRecords.grantId, grantId))),
          ).then(() => undefined),
      };
    };

    const activeUser = (id: string) =>
      Schema.is(Uuid)(id)
        ? db
            .query((d) =>
              d
                .select({ id: users.id, email: users.email, canUseModels: accountModelAccess })
                .from(users)
                .leftJoin(oidcIdentities, accountIdentity)
                .where(and(eq(users.id, id), activeAccount))
                .limit(1),
            )
            .pipe(Effect.map((rows) => Option.fromNullishOr(rows[0])))
        : Effect.succeed(Option.none());

    const provider = new Provider(issuer, {
      adapter: adapterFor,
      jwks: { keys },
      cookies: {
        keys: [derive(config.jwtSecret, "great-minds/oauth-cookies").toString("base64url")],
      },
      scopes: OIDC_SCOPES,
      clients: [
        {
          client_id: CLI_CLIENT,
          client_name: "Great Minds CLI",
          application_type: "native",
          token_endpoint_auth_method: "none",
          grant_types: [DEVICE_GRANT, "refresh_token"],
          response_types: [],
          redirect_uris: [],
        },
      ],
      // A client may register for the access scopes the MCP challenge names. They are scopes of
      // the resource, granted per sign-in on the approval page, so they are not kept on the
      // client, whose own scope list only limits the sign-in scopes.
      extraClientMetadata: {
        properties: ["scope"],
        validator: (_ctx, _key, value, metadata) => {
          if (typeof value !== "string") return;
          const kept = value.split(" ").filter((scope) => scope !== "" && !SCOPES.includes(scope));
          if (kept.length === 0) delete metadata.scope;
          else metadata.scope = kept.join(" ");
        },
      },
      extraParams: {
        computer: (_ctx, value) => {
          if (value !== undefined && value.length > COMPUTER_NAME_LIMIT)
            throw new errors.InvalidRequest(
              `computer must be at most ${COMPUTER_NAME_LIMIT} characters`,
            );
        },
      },
      ttl: {
        AccessToken: 60 * 60,
        AuthorizationCode: 60,
        DeviceCode: 10 * 60,
        Grant: 10 * 365 * DAY,
        IdToken: 60 * 60,
        Interaction: 60 * 60,
        RefreshToken: UNUSED_LIMIT,
        Session: 14 * DAY,
      },
      expiresWithSession: () => false,
      responseTypes: ["code"],
      pkce: { required: () => true },
      clientBasedCORS: (_ctx, requestOrigin, client) =>
        (client.redirectUris ?? []).some((uri) => URL.parse(uri)?.origin === requestOrigin),
      findAccount: (_ctx, id) =>
        run(activeUser(id)).then((user) =>
          Option.isSome(user) ? { accountId: id, claims: () => ({ sub: id }) } : undefined,
        ),
      interactions: { url: (_ctx, interaction) => `/v1/auth/oauth/${interaction.uid}` },
      issueRefreshToken: (_ctx, client) => client.grantTypeAllowed("refresh_token"),
      features: {
        devInteractions: { enabled: false },
        deviceFlow: {
          enabled: true,
          userCodeInputSource: (ctx, _form, out, err) => {
            const reason = err === undefined ? undefined : deviceFailures[err.name];
            ctx.redirect(
              cliPage(
                err?.name === "AbortedError"
                  ? { status: "cancelled" }
                  : out === undefined || err?.name === "NoCodeError"
                    ? {}
                    : { status: "error", reason: reason ?? "failed" },
              ),
            );
          },
          userCodeConfirmSource: (ctx, form) => {
            ctx.type = "html";
            ctx.body = `<!doctype html><html><head><meta charset="utf-8"><title>Great Minds</title></head><body>${form}<noscript><button form="op.deviceConfirmForm" type="submit">Continue</button></noscript><script>document.forms[0].submit()</script></body></html>`;
          },
          successSource: (ctx) => {
            ctx.redirect(cliPage({ status: "approved" }));
          },
        },
        registration: { enabled: true },
        revocation: { enabled: true },
        rpInitiatedLogout: { enabled: false },
        resourceIndicators: {
          enabled: true,
          defaultResource: (_ctx: KoaContextWithOIDC, client: Client) => resourceFor(client),
          useGrantedResource: () => true,
          getResourceServerInfo: (_ctx: KoaContextWithOIDC, indicator: string, client: Client) => {
            if (indicator !== resourceFor(client)) throw new errors.InvalidTarget();
            return {
              scope: SCOPES.join(" "),
              audience: indicator,
              accessTokenFormat: "opaque",
              accessTokenTTL: 60 * 60,
            };
          },
        },
      },
    });
    provider.proxy = Option.isSome(config.clientIpHeader);
    const callback = provider.callback();

    const starts = new Map<string, number[]>();
    const overLimit = (request: HttpServerRequest.HttpServerRequest, url: string) => {
      if (request.method !== "POST" || !LIMITED_PATHS.has(url.split("?")[0] ?? "")) return false;
      const address = clientAddress(request, config.clientIpHeader);
      if (address === null) return false;
      const now = runtimeClock.currentTimeMillisUnsafe();
      const recent = (starts.get(address) ?? []).filter(
        (at) => now - at < STARTS_PER_ADDRESS.windowMs,
      );
      if (recent.length >= STARTS_PER_ADDRESS.limit) return true;
      starts.set(address, [...recent, now]);
      return false;
    };

    const serve =
      (path: (url: string) => string) => (request: HttpServerRequest.HttpServerRequest) =>
        Effect.callback<HttpServerResponse.HttpServerResponse>((resume) => {
          const { req, res } = toNode(request);
          const url = path(req.url ?? "/");
          if (overLimit(request, url)) {
            resume(
              Effect.succeed(
                HttpServerResponse.jsonUnsafe(
                  {
                    error: "too_many_requests",
                    error_description:
                      "Too many sign-in attempts from this network. Try again later.",
                  },
                  {
                    status: 429,
                    headers: { "Retry-After": String(STARTS_PER_ADDRESS.windowMs / 1000) },
                  },
                ),
              ),
            );
            return;
          }
          Object.assign(req, { originalUrl: `${MOUNT}${url}`, url });
          const done = () =>
            resume(Effect.succeed(HttpServerResponse.empty({ status: res.statusCode })));
          res.once("finish", done);
          res.once("close", done);
          void callback(req, res);
        });

    const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
    const resourceMetadata = (resource: string) =>
      HttpServerResponse.jsonUnsafe({
        resource,
        authorization_servers: [issuer],
        scopes_supported: SCOPES,
        bearer_methods_supported: ["header"],
      });
    const routes = Layer.mergeAll(
      HttpRouter.add(
        "*",
        `${MOUNT}/*`,
        serve((url) => url.slice(MOUNT.length) || "/"),
      ),
      HttpRouter.add(
        "GET",
        `/.well-known/oauth-authorization-server${MOUNT}`,
        serve(() => "/.well-known/openid-configuration"),
      ),
      HttpRouter.add(
        "GET",
        `/.well-known/oauth-protected-resource${MCP_PATH}`,
        resourceMetadata(mcpResource),
      ),
      HttpRouter.add(
        "GET",
        `/.well-known/oauth-protected-resource${API_PATH}`,
        resourceMetadata(apiResource),
      ),
      HttpRouter.add(
        "GET",
        "/v1/auth/oauth/:uid",
        Effect.map(HttpRouter.params, (params) =>
          HttpServerResponse.redirect(
            new URL(`/oauth?uid=${encodeURIComponent(params.uid ?? "")}`, config.publicWebUrl),
            { status: 303 },
          ),
        ),
      ),
    );

    const interaction = (uid: string, request: HttpServerRequest.HttpServerRequest) =>
      Effect.tryPromise(() => {
        const { req, res } = toNode(request);
        return provider.interactionDetails(req, res);
      }).pipe(
        Effect.filterOrFail(
          (details) => details.uid === uid,
          () => undefined,
        ),
        Effect.mapError(
          () =>
            new NotFound({
              detail:
                "This sign-in request has expired or was started in another browser. Start it again from your app.",
            }),
        ),
      );

    const describe = (uid: string, request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const details = yield* interaction(uid, request);
        const client = yield* Effect.promise(() =>
          provider.Client.find(String(details.params.client_id)),
        );
        const device =
          details.deviceCode === undefined
            ? undefined
            : yield* Effect.promise(() =>
                provider.DeviceCode.find(String(details.deviceCode), { ignoreExpiration: true }),
              );
        const redirect =
          details.params.redirect_uri === undefined
            ? null
            : (URL.parse(String(details.params.redirect_uri))?.host ??
              String(details.params.redirect_uri));
        const granted = requestedScopes(details.params.scope);
        return {
          client_name: client?.clientName ?? null,
          redirect_host: redirect,
          user_code:
            device === undefined
              ? null
              : `${device.userCode.slice(0, 4)}-${device.userCode.slice(4)}`,
          computer: details.params.computer === undefined ? null : String(details.params.computer),
          can_ask: granted.includes("ask"),
          can_change: granted.includes("change"),
        };
      });

    const decide = (
      uid: string,
      request: HttpServerRequest.HttpServerRequest,
      userId: Uuid,
      decision: OAuthDecision,
    ) =>
      Effect.gen(function* () {
        const details = yield* interaction(uid, request);
        if (details.session?.accountId !== undefined && details.session.accountId !== userId)
          return yield* new Forbidden({
            detail: "This sign-in request belongs to another account. Sign out and start it again.",
          });
        const { req, res } = toNode(request);
        if (!decision.approve)
          return yield* Effect.promise(() =>
            provider.interactionResult(
              req,
              res,
              { error: "access_denied", error_description: "The request was declined." },
              { mergeWithLastSubmission: false },
            ),
          );
        const clientId = String(details.params.client_id);
        const client = yield* Effect.promise(() => provider.Client.find(clientId));
        if (client === undefined) return yield* Effect.die(new Error("client not found"));
        return yield* Effect.promise(async () => {
          const grant =
            (details.grantId === undefined
              ? undefined
              : await provider.Grant.find(details.grantId)) ??
            new provider.Grant({ accountId: userId, clientId });
          const requested = String(details.params.scope ?? "").split(" ");
          grant.addOIDCScope(OIDC_SCOPES.filter((scope) => requested.includes(scope)));
          // The scopes the person left off are recorded as declined, so the request is settled
          // and they are not asked again; an earlier choice for this app is replaced.
          const resource = resourceFor(client);
          const granted = chosenScopes(details.params.scope, decision);
          const declined = requestedScopes(details.params.scope).filter(
            (scope) => !granted.includes(scope),
          );
          const { [resource]: _previous, ...otherDeclined } = grant.rejected?.resources ?? {};
          grant.resources = { ...grant.resources, [resource]: granted.join(" ") };
          grant.rejected = {
            ...grant.rejected,
            resources:
              declined.length === 0
                ? otherDeclined
                : { ...otherDeclined, [resource]: declined.join(" ") },
          };
          const grantId = await grant.save();
          const connection = {
            userId,
            clientId,
            clientName: client.clientName ?? null,
            computer:
              details.params.computer === undefined ? null : String(details.params.computer),
            canAsk: granted.includes("ask"),
            canChange: granted.includes("change"),
          };
          await run(
            db.write((d) =>
              d
                .insert(oauthConnections)
                .values({ grantId, ...connection })
                .onConflictDoUpdate({ target: oauthConnections.grantId, set: connection }),
            ),
          );
          return provider.interactionResult(
            req,
            res,
            { login: { accountId: userId }, consent: { grantId } },
            { mergeWithLastSubmission: false },
          );
        });
      });

    const authenticate = (token: string, use: "api" | "mcp") =>
      Effect.gen(function* () {
        const accepted = use === "mcp" ? [apiResource, mcpResource] : [apiResource];
        const found = yield* Effect.promise(() => provider.AccessToken.find(token));
        if (
          found === undefined ||
          found.isExpired ||
          ![found.aud]
            .flat()
            .some((audience) => audience !== undefined && accepted.includes(audience))
        )
          return yield* new Unauthorized({ detail: "Invalid credentials" });
        const granted = new Set(String(found.scope ?? "").split(" "));
        const user = yield* activeUser(found.accountId);
        if (Option.isNone(user)) return yield* new Unauthorized({ detail: "Invalid credentials" });
        const grantId = found.grantId;
        const [connection] =
          grantId === undefined
            ? []
            : yield* db.query((d) =>
                d
                  .select({ lastUsedAt: oauthConnections.lastUsedAt })
                  .from(oauthConnections)
                  .where(
                    and(
                      eq(oauthConnections.grantId, grantId),
                      eq(oauthConnections.userId, user.value.id),
                    ),
                  )
                  .limit(1),
              );
        const now = yield* DateTime.nowAsDate;
        if (
          connection !== undefined &&
          (connection.lastUsedAt === null ||
            now.getTime() - connection.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS)
        )
          yield* db.write((d) =>
            d
              .update(oauthConnections)
              .set({ lastUsedAt: now })
              .where(eq(oauthConnections.grantId, grantId ?? "")),
          );
        return {
          user_id: user.value.id,
          email: user.value.email,
          credential_kind: "oauth",
          can_use_models: user.value.canUseModels,
          key_id: null,
          session_id: null,
          scope: {
            vault_ids: null,
            can_ask: granted.has("ask"),
            can_change: granted.has("change"),
          },
        } satisfies AuthContext;
      });

    const forgetGrants = (grantIds: readonly string[]) =>
      grantIds.length === 0
        ? Effect.void
        : db.transaction((tx) =>
            Effect.gen(function* () {
              yield* tx
                .delete(oauthRecords)
                .where(
                  or(
                    inArray(oauthRecords.grantId, [...grantIds]),
                    and(eq(oauthRecords.model, "Grant"), inArray(oauthRecords.id, [...grantIds])),
                  ),
                );
              yield* tx
                .delete(oauthConnections)
                .where(inArray(oauthConnections.grantId, [...grantIds]));
            }),
          );

    const liveGrant = sql`exists (select 1 from ${oauthRecords} where ${oauthRecords.model} = 'Grant' and ${oauthRecords.id} = ${oauthConnections.grantId})`;

    const connections = (userId: Uuid) =>
      db
        .query((d) =>
          d
            .select()
            .from(oauthConnections)
            .where(and(eq(oauthConnections.userId, userId), liveGrant))
            .orderBy(desc(oauthConnections.createdAt)),
        )
        .pipe(
          Effect.map((rows) =>
            rows.map((row): OAuthConnection => ({
              grant_id: row.grantId,
              client_name: row.clientName,
              computer: row.computer,
              can_ask: row.canAsk,
              can_change: row.canChange,
              created_at: row.createdAt,
              last_used_at: row.lastUsedAt,
            })),
          ),
        );

    const revoke = (userId: Uuid, grantId: string) =>
      Effect.gen(function* () {
        const [owned] = yield* db.query((d) =>
          d
            .select({ grantId: oauthConnections.grantId })
            .from(oauthConnections)
            .where(
              and(
                eq(oauthConnections.grantId, grantId),
                eq(oauthConnections.userId, userId),
                liveGrant,
              ),
            )
            .limit(1),
        );
        if (owned === undefined) return yield* new NotFound({ detail: "Connected app not found" });
        yield* forgetGrants([grantId]);
      });

    const purgeOnce = Effect.gen(function* () {
      const now = yield* DateTime.nowAsDate;
      const cutoff = new Date(now.getTime() - RETENTION_HOURS * 60 * 60 * 1000);
      const purged = yield* db.write((d) =>
        d
          .delete(oauthRecords)
          .where(lt(oauthRecords.expiresAt, cutoff))
          .returning({ id: oauthRecords.id }),
      );
      const unused = new Date(now.getTime() - UNUSED_LIMIT * 1000);
      const lapsed = yield* db.query((d) =>
        d
          .select({ grantId: oauthConnections.grantId })
          .from(oauthConnections)
          .where(
            or(
              lt(
                sql`coalesce(${oauthConnections.lastUsedAt}, ${oauthConnections.createdAt})`,
                unused,
              ),
              sql`not ${liveGrant}`,
            ),
          ),
      );
      yield* forgetGrants(lapsed.map((row) => row.grantId));
      return purged.length + lapsed.length;
    });

    return {
      resourceMetadataUrl,
      routes,
      describe,
      decide,
      authenticate,
      connections,
      revoke,
      purgeOnce,
    } satisfies OAuthShape;
  }),
);

export const OAuthRetentionLoopLive = reconcilerLoop({
  failureEvent: "oauth.retention_failed",
  interval: RECONCILE_EVERY.retention,
  tick: Effect.flatMap(OAuth, (oauth) => oauth.purgeOnce),
});
