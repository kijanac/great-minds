import {
  type AuthContext,
  AuthMiddleware,
  CurrentAuth,
  Forbidden,
  Requires,
  Unauthorized,
  UsesModels,
} from "@great-minds/domain";
import { Context, Effect, Layer, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";

import { AuthService, keyRefusal, LocalConnection, modelRefusal } from "../accounts/auth.ts";
import { AppConfig } from "../platform/config.ts";
import { OAuth } from "../accounts/oauth.ts";
import {
  crossSiteRefusal,
  sessionCookieName,
  WebSessionService,
} from "../accounts/web-sessions.ts";

export const bearerCredential = (token: string, use: "api" | "mcp") =>
  Effect.gen(function* () {
    const auth = yield* AuthService;
    const oauth = yield* OAuth;
    return yield* auth
      .authenticateBearer(token)
      .pipe(Effect.catchTag("Unauthorized", () => oauth.authenticate(token, use)));
  });

export const accessRefusal = (current: AuthContext, annotations: Context.Context<never>) =>
  keyRefusal(current, Context.get(annotations, Requires)) ??
  (Context.get(annotations, UsesModels) ? modelRefusal(current) : undefined);

export const AuthMiddlewareLive = Layer.effect(
  AuthMiddleware,
  Effect.gen(function* () {
    const auth = yield* AuthService;
    const oauth = yield* OAuth;
    const sessions = yield* WebSessionService;
    const config = yield* AppConfig;
    const cookieName = sessionCookieName(config.publicWebUrl);
    const fromSession = (request: HttpServerRequest.HttpServerRequest, token: string) =>
      Effect.gen(function* () {
        const refusal = crossSiteRefusal(request, config.publicWebUrl);
        if (refusal !== undefined) return yield* refusal;
        return yield* sessions.authenticate(token);
      });
    const fromBearer = (token: string) =>
      bearerCredential(token, "api").pipe(
        Effect.provideService(AuthService, auth),
        Effect.provideService(OAuth, oauth),
      );
    return {
      bearer: (httpEffect, { credential, endpoint }) =>
        Effect.gen(function* () {
          const token = Redacted.value(credential);
          const request = yield* HttpServerRequest.HttpServerRequest;
          const cookie = request.cookies[cookieName] ?? "";
          const current =
            token !== ""
              ? yield* fromBearer(token)
              : cookie !== ""
                ? yield* fromSession(request, cookie)
                : (yield* LocalConnection)
                  ? yield* auth.localOwner
                  : yield* new Unauthorized({ detail: "Invalid credentials" });
          const refusal = accessRefusal(current, endpoint.annotations);
          if (refusal !== undefined) return yield* new Forbidden({ detail: refusal });
          return yield* Effect.provideService(httpEffect, CurrentAuth, current);
        }),
    };
  }),
);
