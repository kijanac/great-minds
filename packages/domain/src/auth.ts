import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, KeyScope, Requires } from "./access.ts";
import {
  Forbidden,
  NotFound,
  ServiceUnavailable,
  TooManyRequests,
  Unauthorized,
  Validation,
} from "./errors.ts";
import { Email, IsoDateTime, Uuid } from "./primitives.ts";

export const RequestCodeInput = Schema.Struct({
  email: Email,
});
export type RequestCodeInput = typeof RequestCodeInput.Type;

export const VerifyCodeInput = Schema.Struct({
  email: Email,
  code: Schema.String,
});
export type VerifyCodeInput = typeof VerifyCodeInput.Type;

export const ConfirmCodeInput = Schema.Struct({
  code: Schema.String,
});
export type ConfirmCodeInput = typeof ConfirmCodeInput.Type;

export const Base64Url = Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)));
export type Base64Url = typeof Base64Url.Type;

export const AuthenticatorTransport = Schema.Literals([
  "ble",
  "cable",
  "hybrid",
  "internal",
  "nfc",
  "smart-card",
  "usb",
]);
export type AuthenticatorTransport = typeof AuthenticatorTransport.Type;

const PublicKeyCredentialDescriptor = Schema.Struct({
  id: Base64Url,
  type: Schema.Literal("public-key"),
  transports: Schema.optionalKey(Schema.mutable(Schema.Array(AuthenticatorTransport))),
});

const ClientExtensionResults = Schema.Struct({
  appid: Schema.optionalKey(Schema.Boolean),
  credProps: Schema.optionalKey(Schema.Struct({ rk: Schema.optionalKey(Schema.Boolean) })),
  hmacCreateSecret: Schema.optionalKey(Schema.Boolean),
});

const ClientExtensionInputs = Schema.Struct({
  appid: Schema.optionalKey(Schema.String),
  credProps: Schema.optionalKey(Schema.Boolean),
  hmacCreateSecret: Schema.optionalKey(Schema.Boolean),
  minPinLength: Schema.optionalKey(Schema.Boolean),
});

const AuthenticatorAttachment = Schema.Literals(["cross-platform", "platform"]);

const RegistrationResponse = Schema.Struct({
  id: Base64Url,
  rawId: Base64Url,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    attestationObject: Base64Url,
    authenticatorData: Schema.optionalKey(Base64Url),
    transports: Schema.optionalKey(Schema.Array(AuthenticatorTransport)),
    publicKeyAlgorithm: Schema.optionalKey(Schema.Number),
    publicKey: Schema.optionalKey(Base64Url),
  }),
  authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
  clientExtensionResults: ClientExtensionResults,
  type: Schema.Literal("public-key"),
});

export const PasskeyRegistration = Schema.Struct({
  ...RegistrationResponse.fields,
  name: Schema.NonEmptyString.pipe(Schema.check(Schema.isPattern(/\S/))),
});
export type PasskeyRegistration = typeof PasskeyRegistration.Type;

export const PasskeyAuthentication = Schema.Struct({
  id: Base64Url,
  rawId: Base64Url,
  response: Schema.Struct({
    clientDataJSON: Base64Url,
    authenticatorData: Base64Url,
    signature: Base64Url,
    userHandle: Schema.optionalKey(Base64Url),
  }),
  authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
  clientExtensionResults: ClientExtensionResults,
  type: Schema.Literal("public-key"),
});
export type PasskeyAuthentication = typeof PasskeyAuthentication.Type;

export const PasskeyRegistrationOptions = Schema.Struct({
  rp: Schema.Struct({
    id: Schema.optionalKey(Schema.String),
    name: Schema.String,
  }),
  user: Schema.Struct({
    id: Base64Url,
    name: Schema.String,
    displayName: Schema.String,
  }),
  challenge: Base64Url,
  pubKeyCredParams: Schema.mutable(
    Schema.Array(
      Schema.Struct({
        alg: Schema.Number,
        type: Schema.Literal("public-key"),
      }),
    ),
  ),
  timeout: Schema.optionalKey(Schema.Number),
  excludeCredentials: Schema.optionalKey(
    Schema.mutable(Schema.Array(PublicKeyCredentialDescriptor)),
  ),
  authenticatorSelection: Schema.optionalKey(
    Schema.Struct({
      authenticatorAttachment: Schema.optionalKey(AuthenticatorAttachment),
      residentKey: Schema.optionalKey(Schema.Literals(["discouraged", "preferred", "required"])),
      requireResidentKey: Schema.optionalKey(Schema.Boolean),
      userVerification: Schema.optionalKey(
        Schema.Literals(["discouraged", "preferred", "required"]),
      ),
    }),
  ),
  hints: Schema.optionalKey(
    Schema.mutable(Schema.Array(Schema.Literals(["hybrid", "security-key", "client-device"]))),
  ),
  attestation: Schema.optionalKey(Schema.Literals(["direct", "enterprise", "none"])),
  attestationFormats: Schema.optionalKey(
    Schema.mutable(
      Schema.Array(
        Schema.Literals([
          "fido-u2f",
          "packed",
          "android-safetynet",
          "android-key",
          "tpm",
          "apple",
          "none",
        ]),
      ),
    ),
  ),
  extensions: Schema.optionalKey(ClientExtensionInputs),
});
export type PasskeyRegistrationOptions = typeof PasskeyRegistrationOptions.Type;

export const PasskeyAuthenticationOptions = Schema.Struct({
  challenge: Base64Url,
  timeout: Schema.optionalKey(Schema.Number),
  rpId: Schema.optionalKey(Schema.String),
  allowCredentials: Schema.optionalKey(Schema.mutable(Schema.Array(PublicKeyCredentialDescriptor))),
  userVerification: Schema.optionalKey(Schema.Literals(["discouraged", "preferred", "required"])),
  hints: Schema.optionalKey(
    Schema.mutable(Schema.Array(Schema.Literals(["hybrid", "security-key", "client-device"]))),
  ),
  extensions: Schema.optionalKey(ClientExtensionInputs),
});
export type PasskeyAuthenticationOptions = typeof PasskeyAuthenticationOptions.Type;

export const Passkey = Schema.Struct({
  id: Uuid,
  name: Schema.String,
  created_at: IsoDateTime,
  last_used_at: Schema.NullOr(IsoDateTime),
  transports: Schema.Array(AuthenticatorTransport),
});
export type Passkey = typeof Passkey.Type;

export const ApiKeyCreate = Schema.Struct({
  label: Schema.String,
  vault_ids: Schema.optionalKey(Schema.NullOr(Schema.Array(Uuid))),
  can_ask: Schema.optionalKey(Schema.Boolean),
  can_change: Schema.optionalKey(Schema.Boolean),
  expires_at: Schema.optionalKey(Schema.NullOr(IsoDateTime)),
});
export type ApiKeyCreate = typeof ApiKeyCreate.Type;

export const ApiKey = Schema.Struct({
  id: Uuid,
  label: Schema.String,
  created_at: IsoDateTime,
  revoked: Schema.Boolean,
  ...KeyScope.fields,
  expires_at: Schema.NullOr(IsoDateTime),
  last_used_at: Schema.NullOr(IsoDateTime),
});
export type ApiKey = typeof ApiKey.Type;

export const ApiKeyWithSecret = Schema.Struct({
  ...ApiKey.fields,
  raw_key: Schema.String,
});
export type ApiKeyWithSecret = typeof ApiKeyWithSecret.Type;

export const SignInMethods = Schema.Struct({
  codes: Schema.Boolean,
  email: Schema.Boolean,
  passkey: Schema.Boolean,
  oidc: Schema.NullOr(Schema.Struct({ name: Schema.String })),
});
export type SignInMethods = typeof SignInMethods.Type;

export const AccessState = Schema.Literals(["pending", "granted", "denied"]);
export type AccessState = typeof AccessState.Type;

export const AccessEntry = Schema.Struct({
  id: Uuid,
  user_id: Schema.NullOr(Uuid),
  name: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  access: AccessState,
  requested_at: IsoDateTime,
  decided_at: Schema.NullOr(IsoDateTime),
});
export type AccessEntry = typeof AccessEntry.Type;

export const AccessDecision = Schema.Struct({
  access: Schema.Literals(["granted", "denied"]),
});
export type AccessDecision = typeof AccessDecision.Type;

export const SignInLink = Schema.Struct({ url: Schema.String, expires_at: IsoDateTime });
export type SignInLink = typeof SignInLink.Type;

export const SignInLinkCode = Schema.Struct({
  code: Schema.String.pipe(Schema.check(Schema.isMaxLength(100))),
});
export type SignInLinkCode = typeof SignInLinkCode.Type;

export const OAuthRequest = Schema.Struct({
  client_name: Schema.NullOr(Schema.String),
  redirect_host: Schema.NullOr(Schema.String),
  user_code: Schema.NullOr(Schema.String),
  computer: Schema.NullOr(Schema.String),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
});
export type OAuthRequest = typeof OAuthRequest.Type;

export const OAuthConnection = Schema.Struct({
  grant_id: Schema.String,
  client_name: Schema.NullOr(Schema.String),
  computer: Schema.NullOr(Schema.String),
  can_ask: Schema.Boolean,
  can_change: Schema.Boolean,
  created_at: IsoDateTime,
  last_used_at: Schema.NullOr(IsoDateTime),
});
export type OAuthConnection = typeof OAuthConnection.Type;

export const WebSession = Schema.Struct({
  id: Uuid,
  browser: Schema.String,
  created_at: IsoDateTime,
  last_used_at: IsoDateTime,
  current: Schema.Boolean,
});
export type WebSession = typeof WebSession.Type;

export const WebSessions = Schema.Struct({
  sessions: Schema.Array(WebSession),
  confirmed_until: Schema.NullOr(IsoDateTime),
});
export type WebSessions = typeof WebSessions.Type;

export const OAuthDecision = Schema.Struct({ approve: Schema.Boolean });
export type OAuthDecision = typeof OAuthDecision.Type;

export const OAuthDecided = Schema.Struct({ redirect_to: Schema.String });
export type OAuthDecided = typeof OAuthDecided.Type;

export const AccountDeleteRequest = Schema.Struct({
  confirm: Schema.Literal("DELETE"),
});
export type AccountDeleteRequest = typeof AccountDeleteRequest.Type;

export const Me = Schema.Struct({
  user_id: Uuid,
  email: Schema.NullOr(Email),
  admin: Schema.Boolean,
  can_use_models: Schema.Boolean,
  key: Schema.NullOr(Schema.Struct({ key_id: Uuid, ...KeyScope.fields })),
});
export type Me = typeof Me.Type;
const TooManyRequestsResponse = TooManyRequests.pipe(
  HttpApiSchema.encodeToWithHeaders(
    {
      body: TooManyRequests,
      headers: { "retry-after": Schema.optional(Schema.FiniteFromString) },
    },
    {
      decode: ({ body }) => body,
      encode: (error) => ({
        body: error,
        headers: { "retry-after": error.retry_after_seconds },
      }),
    },
  ),
);

export const AuthApi = HttpApiGroup.make("auth")
  .add(
    HttpApiEndpoint.post("logout", "/auth/logout", {
      success: HttpApiSchema.NoContent,
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("listWebSessions", "/auth/sessions", {
      success: WebSessions,
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("revokeWebSession", "/auth/sessions/:id", {
      params: { id: Uuid },
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("revokeOtherWebSessions", "/auth/sessions/sign-out-others", {
      success: HttpApiSchema.NoContent,
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("confirmPasskey", "/auth/confirm/passkey", {
      payload: PasskeyAuthentication,
      success: HttpApiSchema.NoContent,
      error: [Unauthorized, Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("confirmCode", "/auth/confirm/code", {
      payload: ConfirmCodeInput,
      success: HttpApiSchema.NoContent,
      error: [Unauthorized, Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("passkeyRegisterOptions", "/auth/passkeys/register-options", {
      success: PasskeyRegistrationOptions,
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("registerPasskey", "/auth/passkeys/register", {
      payload: PasskeyRegistration,
      success: Passkey.pipe(HttpApiSchema.status("Created")),
      error: [Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("listPasskeys", "/auth/passkeys", {
      success: Schema.Array(Passkey),
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("deletePasskey", "/auth/passkeys/:id", {
      params: {
        id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("createApiKey", "/auth/api-keys", {
      payload: ApiKeyCreate,
      success: ApiKeyWithSecret.pipe(HttpApiSchema.status("Created")),
      error: [Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("listApiKeys", "/auth/api-keys", {
      success: Schema.Array(ApiKey),
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("deleteApiKey", "/auth/api-keys/:key_id", {
      params: {
        key_id: Uuid,
      },
      success: HttpApiSchema.NoContent,
      error: [NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.get("listConnections", "/auth/connections", {
      success: Schema.Array(OAuthConnection),
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.delete("revokeConnection", "/auth/connections/:grant_id", {
      params: { grant_id: Schema.String },
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("listAccess", "/auth/access", {
      success: Schema.Array(AccessEntry),
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("decideAccess", "/auth/access/:id", {
      params: { id: Uuid },
      payload: AccessDecision,
      success: HttpApiSchema.NoContent,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("createSignInLink", "/auth/links", {
      success: SignInLink.pipe(HttpApiSchema.status("Created")),
      error: Forbidden,
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("getOAuthRequest", "/auth/oauth/:uid/request", {
      params: { uid: Schema.String },
      success: OAuthRequest,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.post("decideOAuthRequest", "/auth/oauth/:uid/decision", {
      params: { uid: Schema.String },
      payload: OAuthDecision,
      success: OAuthDecided,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("getMe", "/auth/me", {
      success: Me,
    }).annotate(Requires, "read"),
    HttpApiEndpoint.delete("deleteMe", "/auth/me", {
      payload: AccountDeleteRequest,
      success: HttpApiSchema.NoContent,
      error: [NotFound, Validation],
    }).annotate(Requires, "account"),
  )
  .middleware(AuthMiddleware)
  .add(
    HttpApiEndpoint.post("requestCode", "/auth/request-code", {
      payload: RequestCodeInput,
      success: HttpApiSchema.NoContent,
      error: [ServiceUnavailable, TooManyRequestsResponse, Validation],
    }),
    HttpApiEndpoint.post("verifyCode", "/auth/verify-code", {
      payload: VerifyCodeInput,
      success: HttpApiSchema.NoContent,
      error: [Unauthorized, Forbidden, Validation],
    }),
    HttpApiEndpoint.post("passkeyAuthenticationOptions", "/auth/passkeys/options", {
      success: PasskeyAuthenticationOptions,
    }),
    HttpApiEndpoint.post("verifyPasskey", "/auth/passkeys/verify", {
      payload: PasskeyAuthentication,
      success: HttpApiSchema.NoContent,
      error: [Unauthorized, Forbidden, Validation],
    }),
    HttpApiEndpoint.get("signInMethods", "/auth/methods", {
      success: SignInMethods,
    }),
    HttpApiEndpoint.post("redeemSignInLink", "/auth/links/redeem", {
      payload: SignInLinkCode,
      success: HttpApiSchema.NoContent,
      error: [Unauthorized, Forbidden, Validation],
    }),
  );
