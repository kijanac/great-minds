import { errorMessage } from "@great-minds/client";
import { Effect, Schema } from "effect";

import {
  DeviceSignInUnavailable,
  LoginCancelled,
  LoginExpired,
  SignInEnded,
  SignInRenewalFailed,
} from "./errors.ts";

export const CLI_CLIENT = "gm-cli";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const endpoint = (apiUrl: string, path: string) => `${apiUrl.replace(/\/$/, "")}/oauth${path}`;

const Tokens = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_in: Schema.Number,
});
export type Tokens = typeof Tokens.Type;

const DeviceStarted = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.optionalKey(Schema.Number),
});

const OAuthFailure = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optionalKey(Schema.String),
});

const decodeTokens = Schema.decodeUnknownOption(Tokens);
const decodeStarted = Schema.decodeUnknownOption(DeviceStarted);
const decodeFailure = Schema.decodeUnknownOption(OAuthFailure);

const decodeBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const post = (fetch: typeof globalThis.fetch, url: string, fields: Record<string, string>) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(url, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(fields).toString(),
          signal,
        }),
      catch: errorMessage,
    });
    const text = yield* Effect.tryPromise({ try: () => response.text(), catch: errorMessage });
    const body = text === "" ? {} : yield* decodeBody(text).pipe(Effect.mapError(errorMessage));
    return { status: response.status, body };
  });

export const startDeviceSignIn = (
  fetch: typeof globalThis.fetch,
  apiUrl: string,
  computer: string,
) =>
  post(fetch, endpoint(apiUrl, "/device/auth"), {
    client_id: CLI_CLIENT,
    scope: "read ask change",
    computer,
  }).pipe(
    Effect.mapError((detail) => new DeviceSignInUnavailable({ url: apiUrl, detail })),
    Effect.flatMap(({ status, body }) => {
      const started = decodeStarted(body);
      return status === 200 && started._tag === "Some"
        ? Effect.succeed(started.value)
        : Effect.fail(
            new DeviceSignInUnavailable({
              url: apiUrl,
              detail: decodeFailure(body).pipe((found) =>
                found._tag === "Some"
                  ? (found.value.error_description ?? found.value.error)
                  : `HTTP ${status}`,
              ),
            }),
          );
    }),
  );

export const awaitDeviceApproval = (
  fetch: typeof globalThis.fetch,
  apiUrl: string,
  deviceCode: string,
  intervalSeconds: number,
) =>
  Effect.gen(function* () {
    let interval = intervalSeconds;
    while (true) {
      yield* Effect.sleep(`${interval} seconds`);
      const { status, body } = yield* post(fetch, endpoint(apiUrl, "/token"), {
        grant_type: DEVICE_GRANT,
        device_code: deviceCode,
        client_id: CLI_CLIENT,
      }).pipe(Effect.mapError((detail) => new DeviceSignInUnavailable({ url: apiUrl, detail })));
      const tokens = decodeTokens(body);
      if (status === 200 && tokens._tag === "Some") return tokens.value;
      const failure = decodeFailure(body);
      const error = failure._tag === "Some" ? failure.value.error : `HTTP ${status}`;
      if (error === "authorization_pending") continue;
      if (error === "slow_down") {
        interval += 5;
        continue;
      }
      if (error === "access_denied") return yield* new LoginCancelled();
      if (error === "expired_token") return yield* new LoginExpired();
      return yield* new DeviceSignInUnavailable({ url: apiUrl, detail: error });
    }
  });

export const renewTokens = (fetch: typeof globalThis.fetch, apiUrl: string, refreshToken: string) =>
  Effect.gen(function* () {
    const { status, body } = yield* post(fetch, endpoint(apiUrl, "/token"), {
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: CLI_CLIENT,
    }).pipe(Effect.mapError((detail) => new SignInRenewalFailed({ url: apiUrl, detail })));
    const tokens = decodeTokens(body);
    if (status === 200 && tokens._tag === "Some") return tokens.value;
    const failure = decodeFailure(body);
    if (failure._tag === "Some" && failure.value.error === "invalid_grant")
      return yield* new SignInEnded({ url: apiUrl });
    return yield* new SignInRenewalFailed({
      url: apiUrl,
      detail: failure._tag === "Some" ? failure.value.error : `HTTP ${status}`,
    });
  });

export const revokeSignIn = (
  fetch: typeof globalThis.fetch,
  apiUrl: string,
  refreshToken: string,
) =>
  post(fetch, endpoint(apiUrl, "/token/revocation"), {
    token: refreshToken,
    token_type_hint: "refresh_token",
    client_id: CLI_CLIENT,
  }).pipe(
    Effect.flatMap(({ status }) =>
      status === 200 ? Effect.void : Effect.fail(`the server answered HTTP ${status}`),
    ),
  );
