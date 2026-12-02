import { AuthMiddleware } from "@great-minds/domain";
import { Context, Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware";

type Send = (
  request: HttpClientRequest.HttpClientRequest,
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

type Authenticate = (options: {
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly next: Send;
}) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>;

export class AuthClient extends Context.Service<AuthClient, Authenticate>()(
  "@great-minds/client/AuthClient",
) {}

export const bearerFrom =
  (token: Effect.Effect<string | null>): Authenticate =>
  ({ request, next }) =>
    Effect.flatMap(token, (value) =>
      next(value === null ? request : request.pipe(HttpClientRequest.bearerToken(value))),
    );

export const AuthMiddlewareClientLive = HttpApiMiddleware.layerClient(AuthMiddleware, AuthClient);
