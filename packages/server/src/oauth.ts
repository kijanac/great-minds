import {
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import { Database, oauthRecords, oauthSigningKeys, users } from "@great-minds/database";
import {
  type AuthContext,
  type Email,
  Forbidden,
  NotFound,
  type OAuthRequest,
  Unauthorized,
  Uuid,
} from "@great-minds/domain";
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import Provider, {
  type Adapter,
  type AdapterPayload,
  type KoaContextWithOIDC,
} from "oidc-provider";

import { backgroundLoop } from "./background-loop.ts";
import { ClockService } from "./clock.ts";
import { AppConfig } from "./config.ts";
import { StructuredLogger } from "./logging.ts";

const MOUNT = "/v1/oauth";
const RESOURCE_PATH = "/v1/mcp";
const RESOURCE_SCOPE = "mcp";
const OIDC_SCOPES = ["openid", "offline_access"];
const RETENTION_HOURS = 1;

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
    approve: boolean,
  ) => Effect.Effect<string, NotFound | Forbidden>;
  readonly authenticate: (token: string) => Effect.Effect<AuthContext, Unauthorized>;
  readonly purgeOnce: Effect.Effect<number>;
};

export class OAuth extends Context.Service<OAuth, OAuthShape>()("@great-minds/server/OAuth") {}

const derive = (secret: Redacted.Redacted<string>, purpose: string) =>
  Buffer.from(hkdfSync("sha256", Redacted.value(secret), Buffer.alloc(0), purpose, 32));

const seal = (key: Buffer, plaintext: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
};

const unseal = (key: Buffer, sealed: string) => {
  const bytes = Buffer.from(sealed, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
};

const SigningJwk = Schema.Record(Schema.String, Schema.Unknown);
const decodeJwk = Schema.decodeUnknownSync(Schema.fromJsonString(SigningJwk));
const decodePayload = Schema.decodeUnknownSync(Schema.fromJsonString(SigningJwk));

const newSigningKey = () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { ...privateKey.export({ format: "jwk" }), kid: randomUUID(), alg: "RS256", use: "sig" };
};

const toNode = (request: HttpServerRequest.HttpServerRequest) => ({
  req: NodeHttpServerRequest.toIncomingMessage(request) as IncomingMessage,
  res: NodeHttpServerRequest.toServerResponse(request) as ServerResponse,
});

export const OAuthLive = Layer.effect(
  OAuth,
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const db = yield* Database;
    const clock = yield* ClockService;
    const logger = yield* StructuredLogger;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const origin = config.publicWebUrl.origin;
    const issuer = `${origin}${MOUNT}`;
    const resource = `${origin}${RESOURCE_PATH}`;
    const sealingKey = derive(config.jwtSecret, "great-minds/oauth-signing-keys");

    const opened = (yield* db.query((d) => d.select().from(oauthSigningKeys)))
      .toSorted((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .map((row) => ({
        kid: row.kid,
        jwk: Option.liftThrowable(() => decodeJwk(unseal(sealingKey, row.sealedKey)))(),
      }));
    const unreadable = opened.filter((key) => Option.isNone(key.jwk)).map((key) => key.kid);
    if (unreadable.length > 0) {
      yield* logger.warn("oauth.signing_keys_replaced", {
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
            const now = yield* clock.now;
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
            return decodePayload(row.payload) as AdapterPayload;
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
                expiresAt: expiryOf(yield* clock.now, expiresIn),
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
              const now = Math.floor((yield* clock.now).getTime() / 1000);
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
                .select({ id: users.id, email: users.email, sponsored: users.sponsored })
                .from(users)
                .where(and(eq(users.id, id), isNull(users.deletedAt)))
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
        registration: { enabled: true },
        revocation: { enabled: true },
        rpInitiatedLogout: { enabled: false },
        resourceIndicators: {
          enabled: true,
          defaultResource: () => resource,
          useGrantedResource: () => true,
          getResourceServerInfo: (_ctx: KoaContextWithOIDC, indicator: string) => {
            if (indicator !== resource) throw new Error("unknown resource");
            return { scope: RESOURCE_SCOPE, audience: resource, accessTokenFormat: "opaque" };
          },
        },
      },
    });
    provider.proxy = Option.isSome(config.clientIpHeader);
    const callback = provider.callback();

    const serve =
      (path: (url: string) => string) => (request: HttpServerRequest.HttpServerRequest) =>
        Effect.callback<HttpServerResponse.HttpServerResponse>((resume) => {
          const { req, res } = toNode(request);
          const url = path(req.url ?? "/");
          Object.assign(req, { originalUrl: `${MOUNT}${url}`, url });
          const done = () =>
            resume(Effect.succeed(HttpServerResponse.empty({ status: res.statusCode })));
          res.once("finish", done);
          res.once("close", done);
          void callback(req, res);
        });

    const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${RESOURCE_PATH}`;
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
        `/.well-known/oauth-protected-resource${RESOURCE_PATH}`,
        HttpServerResponse.jsonUnsafe({
          resource,
          authorization_servers: [issuer],
          scopes_supported: [RESOURCE_SCOPE],
          bearer_methods_supported: ["header"],
        }),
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
        const redirect = URL.parse(String(details.params.redirect_uri ?? ""));
        return {
          client_name: client?.clientName ?? null,
          redirect_host: redirect?.host || String(details.params.redirect_uri ?? ""),
        };
      });

    const decide = (
      uid: string,
      request: HttpServerRequest.HttpServerRequest,
      userId: Uuid,
      approve: boolean,
    ) =>
      Effect.gen(function* () {
        const details = yield* interaction(uid, request);
        if (details.session?.accountId !== undefined && details.session.accountId !== userId)
          return yield* new Forbidden({
            detail: "This sign-in request belongs to another account. Sign out and start it again.",
          });
        const { req, res } = toNode(request);
        if (!approve)
          return yield* Effect.promise(() =>
            provider.interactionResult(
              req,
              res,
              { error: "access_denied", error_description: "The request was declined." },
              { mergeWithLastSubmission: false },
            ),
          );
        return yield* Effect.promise(async () => {
          const clientId = String(details.params.client_id);
          const grant =
            (details.grantId === undefined
              ? undefined
              : await provider.Grant.find(details.grantId)) ??
            new provider.Grant({ accountId: userId, clientId });
          const requested = String(details.params.scope ?? "").split(" ");
          grant.addOIDCScope(OIDC_SCOPES.filter((scope) => requested.includes(scope)));
          grant.addResourceScope(resource, RESOURCE_SCOPE);
          const grantId = await grant.save();
          return provider.interactionResult(
            req,
            res,
            { login: { accountId: userId }, consent: { grantId } },
            { mergeWithLastSubmission: false },
          );
        });
      });

    const authenticate = (token: string) =>
      Effect.gen(function* () {
        const found = yield* Effect.promise(() => provider.AccessToken.find(token));
        if (found === undefined || found.isExpired || ![found.aud].flat().includes(resource))
          return yield* new Unauthorized({ detail: "Invalid credentials" });
        const user = yield* activeUser(found.accountId);
        if (Option.isNone(user)) return yield* new Unauthorized({ detail: "Invalid credentials" });
        return {
          user_id: user.value.id,
          email: user.value.email as Email | null,
          credential_kind: "oauth",
          sponsored: user.value.sponsored,
          key_scope: null,
        } satisfies AuthContext;
      });

    const purgeOnce = Effect.gen(function* () {
      const now = yield* clock.now;
      const cutoff = new Date(now.getTime() - RETENTION_HOURS * 60 * 60 * 1000);
      const purged = yield* db.write((d) =>
        d
          .delete(oauthRecords)
          .where(lt(oauthRecords.expiresAt, cutoff))
          .returning({ id: oauthRecords.id }),
      );
      return purged.length;
    });

    return {
      resourceMetadataUrl,
      routes,
      describe,
      decide,
      authenticate,
      purgeOnce,
    } satisfies OAuthShape;
  }),
);

export const OAuthRetentionLoopLive = Layer.effectDiscard(
  Effect.flatMap(OAuth, (oauth) =>
    backgroundLoop({
      failureEvent: "oauth.retention_failed",
      interval: "1 hour",
      tick: oauth.purgeOnce,
    }),
  ),
);
