import {
  CurrentAuth,
  Forbidden,
  ServiceUnavailable,
  Unauthorized,
  type Uuid,
} from "@great-minds/domain";
import { Effect, Option } from "effect";
import { HttpServerRequest } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AuthService } from "../../accounts/auth.ts";
import { clientAddress } from "../../platform/client-address.ts";
import { AppConfig, type SignInMethod } from "../../platform/config.ts";
import { Mailer } from "../../platform/mailer.ts";
import { OAuth } from "../../accounts/oauth.ts";
import { Oidc } from "../../accounts/oidc.ts";
import { PasskeysService } from "../../accounts/passkeys.ts";
import { VaultDeletion } from "../../deletion.ts";
import { browserLabel, crossSiteRefusal, WebSessionService } from "../../accounts/web-sessions.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

const signIn = <E, R>(verified: Effect.Effect<Uuid, E, R>) =>
  Effect.gen(function* () {
    const config = yield* AppConfig;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const refusal = crossSiteRefusal(request, config.publicWebUrl);
    if (refusal !== undefined) return yield* refusal;
    const userId = yield* verified;
    const sessions = yield* WebSessionService;
    const token = yield* sessions.create(userId, browserLabel(request.headers["user-agent"]));
    yield* sessions.setCookie(token);
  });

const offered = (method: SignInMethod, detail: string) =>
  Effect.flatMap(AppConfig, (config) =>
    config.signInMethods.has(method) ? Effect.void : Effect.fail(new Forbidden({ detail })),
  );

const confirmSession = <E, R>(verified: Effect.Effect<Uuid, E, R>) =>
  Effect.gen(function* () {
    const current = yield* CurrentAuth;
    if (current.session_id === null)
      return yield* new Forbidden({ detail: "Only a browser sign-in can be confirmed." });
    const userId = yield* verified;
    if (userId !== current.user_id)
      return yield* new Unauthorized({ detail: "That passkey belongs to a different account." });
    const sessions = yield* WebSessionService;
    yield* sessions.confirm(current.session_id);
  });

export const AuthHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "auth", (handlers) =>
  handlers
    .handle("requestCode", ({ payload }) =>
      Effect.gen(function* () {
        const auth = yield* AuthService;
        const config = yield* AppConfig;
        if (!config.signInMethods.has("email"))
          return yield* new ServiceUnavailable({
            detail: "Email sign-in isn't offered on this server",
          });
        const request = yield* HttpServerRequest.HttpServerRequest;
        yield* auth.requestCode(payload.email, clientAddress(request, config.clientIpHeader));
      }),
    )
    .handle("verifyCode", ({ payload }) =>
      signIn(
        Effect.andThen(
          offered("email", "Email sign-in isn't offered on this server"),
          Effect.flatMap(AuthService, (auth) => auth.verifyCode(payload.email, payload.code)),
        ),
      ),
    )
    .handle("logout", () =>
      Effect.gen(function* () {
        const sessions = yield* WebSessionService;
        const current = yield* CurrentAuth;
        if (current.session_id !== null) yield* sessions.end(current.session_id);
        yield* sessions.clearCookie;
      }),
    )
    .handle("listWebSessions", () =>
      Effect.gen(function* () {
        const sessions = yield* WebSessionService;
        const current = yield* CurrentAuth;
        return yield* sessions.list(current.user_id, current.session_id);
      }),
    )
    .handle("revokeWebSession", ({ params }) =>
      Effect.gen(function* () {
        const sessions = yield* WebSessionService;
        const current = yield* CurrentAuth;
        yield* sessions.revoke(current.user_id, current.session_id, params.id);
        if (params.id === current.session_id) yield* sessions.clearCookie;
      }),
    )
    .handle("revokeOtherWebSessions", () =>
      Effect.gen(function* () {
        const sessions = yield* WebSessionService;
        const current = yield* CurrentAuth;
        yield* sessions.revokeOthers(current.user_id, current.session_id);
      }),
    )
    .handle("confirmPasskey", ({ payload }) =>
      confirmSession(
        Effect.andThen(
          offered("passkey", "Passkeys aren't used on this server"),
          Effect.flatMap(PasskeysService, (passkeys) => passkeys.verify(payload)),
        ),
      ),
    )
    .handle("confirmCode", ({ payload }) =>
      Effect.gen(function* () {
        yield* offered("email", "Email codes aren't offered on this server");
        const auth = yield* AuthService;
        const current = yield* CurrentAuth;
        yield* confirmSession(
          auth.confirmCode(current.user_id, payload.code).pipe(Effect.as(current.user_id)),
        );
      }),
    )
    .handle("passkeyRegisterOptions", () =>
      Effect.gen(function* () {
        const passkeys = yield* PasskeysService;
        const current = yield* CurrentAuth;
        return yield* passkeys.registrationOptions(current.user_id, current.email);
      }),
    )
    .handle("registerPasskey", ({ payload }) =>
      Effect.gen(function* () {
        const passkeys = yield* PasskeysService;
        const current = yield* CurrentAuth;
        return yield* passkeys.register(current.user_id, payload);
      }),
    )
    .handle("passkeyAuthenticationOptions", () =>
      Effect.gen(function* () {
        const passkeys = yield* PasskeysService;
        return yield* passkeys.authenticationOptions();
      }),
    )
    .handle("verifyPasskey", ({ payload }) =>
      signIn(
        Effect.andThen(
          offered("passkey", "Passkeys aren't used on this server"),
          Effect.flatMap(PasskeysService, (passkeys) => passkeys.verify(payload)),
        ),
      ),
    )
    .handle("listPasskeys", () =>
      asUser(PasskeysService, (passkeys, userId) => passkeys.list(userId)),
    )
    .handle("deletePasskey", ({ params }) =>
      asUser(PasskeysService, (passkeys, userId) => passkeys.delete(userId, params.id)),
    )
    .handle("listAccess", () => asUser(Oidc, (oidc, userId) => oidc.list(userId)))
    .handle("decideAccess", ({ params, payload }) =>
      asUser(Oidc, (oidc, userId) => oidc.decide(userId, params.id, payload.access)),
    )
    .handle("setAccessAdmin", ({ params, payload }) =>
      Effect.gen(function* () {
        const current = yield* CurrentAuth;
        if (current.session_id === null)
          return yield* new Forbidden({ detail: "Sign in to Great Minds in a browser first." });
        const oidc = yield* Oidc;
        yield* oidc.setAdmin(current.user_id, params.id, payload.admin);
      }),
    )
    .handle("createSignInLink", () =>
      asUser(AuthService, (auth, userId) => auth.createSignInLink(userId)),
    )
    .handle("listConnections", () => asUser(OAuth, (oauth, userId) => oauth.connections(userId)))
    .handle("revokeConnection", ({ params }) =>
      asUser(OAuth, (oauth, userId) => oauth.revoke(userId, params.grant_id)),
    )
    .handle("getOAuthRequest", ({ params }) =>
      Effect.gen(function* () {
        const oauth = yield* OAuth;
        return yield* oauth.describe(params.uid, yield* HttpServerRequest.HttpServerRequest);
      }),
    )
    .handle("decideOAuthRequest", ({ params, payload }) =>
      Effect.gen(function* () {
        const oauth = yield* OAuth;
        const current = yield* CurrentAuth;
        const request = yield* HttpServerRequest.HttpServerRequest;
        const redirectTo = yield* oauth.decide(
          params.uid,
          request,
          current.user_id,
          payload.approve,
        );
        return { redirect_to: redirectTo };
      }),
    )
    .handle("redeemSignInLink", ({ payload }) =>
      signIn(Effect.flatMap(AuthService, (auth) => auth.redeemSignInLink(payload.code))),
    )
    .handle("createApiKey", ({ payload }) =>
      asUser(AuthService, (auth, userId) =>
        auth.createApiKey(userId, payload.label, {
          vaultIds: payload.vault_ids,
          canAsk: payload.can_ask,
          canChange: payload.can_change,
          expiresAt: payload.expires_at,
        }),
      ),
    )
    .handle("listApiKeys", () => asUser(AuthService, (auth, userId) => auth.listApiKeys(userId)))
    .handle("deleteApiKey", ({ params }) =>
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.revokeApiKeyAs(yield* CurrentAuth, params.key_id);
      }),
    )
    .handle("getMe", () =>
      Effect.gen(function* () {
        const current = yield* CurrentAuth;
        const auth = yield* AuthService;
        return {
          user_id: current.user_id,
          email: current.email,
          admin: yield* auth.isAdmin(current.user_id),
          can_use_models: current.can_use_models,
          key:
            current.key_id === null || current.scope === null
              ? null
              : { key_id: current.key_id, ...current.scope },
        };
      }),
    )
    .handle("deleteMe", () =>
      asUser(VaultDeletion, (deletion, userId) => deletion.deleteAccount(userId)),
    )
    .handle("signInMethods", () =>
      Effect.gen(function* () {
        const mailer = yield* Mailer;
        const config = yield* AppConfig;
        const methods = config.signInMethods;
        return {
          codes: methods.has("email"),
          email: methods.has("email") && mailer.configured,
          passkey: methods.has("passkey"),
          oidc:
            methods.has("oidc") && Option.isSome(config.oidc)
              ? { name: config.oidc.value.name }
              : null,
        };
      }),
    ),
);
