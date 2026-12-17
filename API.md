# Great Minds HTTP API Reference

This document describes the public HTTP API of the Great Minds server. It is
intended for external developers building wrapper services, scripts, and other
integrations against the server.

The API is JSON over HTTP. All versioned endpoints live under the `/v1`
prefix. Most endpoints require authentication with a bearer token (see
[Authentication](#authentication)); the exceptions are the code-based
authentication entry points, passkey authentication option/verification,
the health endpoint, and public share resolution.

The current version of the document covers every endpoint exposed by the
server, the exact request and response shapes, error semantics, and the
server-sent event (SSE) streams used for long-running work.

## Contents

- [Conventions](#conventions)
- [Authentication](#authentication)
- [Errors](#errors)
- [Pagination](#pagination)
- [Endpoint reference](#endpoint-reference)
  - [Auth](#auth)
  - [Meta](#meta)
  - [Refs](#refs)
  - [Vaults](#vaults)
  - [Wiki](#wiki)
  - [Sources](#sources)
  - [Proposals](#proposals)
  - [Ingest](#ingest)
  - [Jobs](#jobs)
  - [Compile](#compile)
  - [Attention](#attention)
  - [Costs](#costs)
  - [Documents](#documents)
  - [Sessions](#sessions)
  - [Replies](#replies)
  - [Shares](#shares)
  - [Public](#public)
- [Integration guide](#integration-guide)
  - [Authenticating](#authenticating)
  - [Listing vaults](#listing-vaults)
  - [Creating a reply](#creating-a-reply)
  - [Consuming the reply stream](#consuming-the-reply-stream)
  - [Pagination](#pagination-1)
  - [Errors table](#errors-table)
- [Endpoint index](#endpoint-index)

## Conventions

### Base URL

All endpoints in the endpoint reference are shown with their full path,
including the `/v1` prefix. For example, the vault list endpoint is:

```
GET /v1/vaults
```

The server may be reached at a host such as `https://api.example.com`; the
full URL for that request would be `https://api.example.com/v1/vaults`.

Two routes live outside the `/v1` prefix:

- `GET /` - operational health check, returns `200` with
  `{"status":"ok"}`, plus `"release"` (the commit the build was made from) when the
  server runs a release image.
- `GET /health` - same as above.

One route under `/v1` is not JSON: `POST /v1/vaults/:vault_id/file-ingests/:batch_id/files/:hash`,
the raw multipart file upload route (documented in
[Ingest](#raw-file-upload-route)).

### Content types

- Requests and responses are `application/json` unless stated otherwise.
- `POST /v1/vaults/:vault_id/sessions/:session_id/export` returns the exported
  file itself: `text/markdown` or `application/pdf`.
- The two stream endpoints (`/stream`) return `text/event-stream`.
- The raw file upload route accepts `multipart/form-data`.

### Identifiers

Field names on the wire are exactly the keys shown in this document
(`snake_case`). The server constrains identifier fields to the following
shapes:

| Kind | Constraint | Example |
| --- | --- | --- |
| `Uuid` | Hex UUID, version 1-8, case-insensitive: `^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$` | `0f8fad5b-d9cb-469f-a165-70867728950e` |
| `SessionId` | `^[A-Za-z0-9][A-Za-z0-9._-]*$` | `session_42` |
| `FileFingerprint` | 64 lowercase hex characters (SHA-256 hex digest) | `a3f5...` (64 chars) |
| `Email` | `^[^\s@]+@[^\s@]+\.[^\s@]+$`, at most 320 characters | `user@example.com` |
| `Base64Url` | `^[A-Za-z0-9_-]+$` | `dGhlIHF1aWNr` |
| `RawSourcePath` | `raw/<dir>/<name>.md` style paths: `^raw\/(?:[A-Za-z0-9_-][A-Za-z0-9._-]*\/)+[A-Za-z0-9_-][A-Za-z0-9._-]*\.md$` | `raw/books/capital.md` |

### Timestamps

Fields named `created_at`, `updated_at`, `completed_at`, `expires_at`,
`last_used_at`, and `ts` are ISO 8601 date-time strings, for example
`2025-06-01T12:34:56.789Z`.

### Optional and nullable fields

The schema distinguishes three cases, and this document is precise about
which applies to every field:

- **Optional** (`optionalKey`): the key may be omitted from the JSON object.
  It is absent when not supplied. An absent key is not the same as `null`.
- **Nullable** (`NullOr`): the key is always present in the object and its
  value may be `null`.
- **Optional and nullable** (`optionalKey(NullOr(...))`): the key may be
  omitted, or present with a `null` value, or present with a value.

Where a request field has a documented default, omitting the field applies
that default. Defaults are noted per field.

### Enumerations

Fields whose values are drawn from a fixed set are documented as enumerated
strings, for example `status: "pending" | "running" | "completed" |
"failed" | "cancelled"`. Sending any other value for such a field results in
a `Validation` error.

### Success status codes

- `200 OK` - default success status.
- `201 Created` - a resource was created. Endpoints that create resources
  return `201` with the created object.
- `202 Accepted` - the request was accepted for asynchronous processing (the
  reply and compile endpoints).
- `204 No Content` - the request succeeded and there is no response body.

Endpoints marked `204` never return a body; endpoints marked `200`/`201`/`202`
return the body described in the response section.

### Authentication requirement

Every endpoint in the reference is marked with **Auth: required** or
**Auth: none**. Endpoints requiring auth accept a browser session cookie, or an
API key or OAuth access token in the `Authorization` header (see
[Authentication](#authentication)).

## Authentication

### Credentials

Four credential kinds are accepted, and the server distinguishes them
internally (see the `credential_kind` note in [Shares](#shares)):

1. **Browser sessions**, set as a cookie by the email code, passkey, OIDC and
   sign-in link flows (below). The cookie is `__Host-gm_session` when the web
   app is served over HTTPS and `gm_session` otherwise; it is `HttpOnly`,
   `SameSite=Lax` and never readable by page scripts. A session ends after 30
   days, or after 14 days without use, whichever comes first.
2. **API keys** created under `POST /v1/auth/api-keys`. API keys are opaque
   strings prefixed with `gm_` and do not expire; revoke them with
   `DELETE /v1/auth/api-keys/:key_id`.
3. **OAuth access tokens** issued by the server's authorization server to the
   command line (device flow) and MCP clients; see [OAuth](#oauth).
4. **The local owner**, for requests over the server's owner socket.

API keys and OAuth tokens are sent in the standard bearer header:

```
Authorization: Bearer <token>
```

When a request carries both, the bearer token is used. API keys and OAuth
tokens are limited credentials: they carry the same scope (which vaults,
whether they can ask, whether they can make changes) and cannot use account
endpoints (API keys, passkeys, signed-in browsers, account deletion, vault
membership), which need a browser session.

A state-changing request (anything but `GET`, `HEAD` and `OPTIONS`) that
authenticates with the session cookie, or that signs in, must come from the
web app itself: it is refused with `403 Forbidden` when its `Sec-Fetch-Site`
header is anything but `same-origin` or `none`, or, when that header is
absent, when its `Origin` differs from the web app's origin.

If the header is missing, empty, or the token is not valid, the server
returns `401 Unauthorized` (for example
`{"_tag": "Unauthorized", "detail": "Invalid credentials"}`). The raw file
upload route returns `{"_tag": "Unauthorized", "detail": "Missing bearer
token"}` when the header is absent.

### Sign-in methods

`SIGN_IN_METHODS` lists the ways a server lets people sign in: any of
`passkey`, `email` and `oidc`, comma-separated (default `passkey,email`).
Methods not listed are refused. `GET /v1/auth/methods` (no auth) reports them:

```json
{ "codes": false, "email": false, "passkey": false, "oidc": { "name": "Vanguard" } }
```

`codes` is whether email codes are accepted at all; `email` is whether this
server can also send them (it has a mail provider).

### OIDC sign-in

With `oidc` listed, the server signs people in with one OpenID Connect
provider: `OIDC_ISSUER` (its issuer URL; endpoints come from its discovery
document), `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` (sent in the token request body,
`client_secret_post`) and `OIDC_NAME` (named when sign-in fails). Register `<PUBLIC_WEB_URL>/v1/auth/oidc/callback` as the
client's redirect URI.

`GET /v1/auth/oidc/start?next=/path` sends the browser to the provider
(authorization code flow with PKCE, state and nonce, kept in a short-lived
sealed cookie); `GET /v1/auth/oidc/callback` checks the ID token and redirects
to `next` with a session cookie. A person is identified by the provider's
`sub`. New identities land on `/login?access=pending` until a server admin
approves them. An existing user row does not grant admission. The exception is
an unlinked account already made an admin by the server operator, matched by
verified email to bootstrap the People screen. Existing granted identities keep
access.

Approval links or creates the account immediately. A verified email can link
an existing active account only if it is not already linked to another identity.
Approval includes use of the server's models without a separate sponsorship
step. Unlinked accounts (including operator-provisioned accounts) retain their
existing model permissions. Credential scopes and vault roles still apply.

Removing someone ends their browser sessions, sign-in links, API keys and app
connections. Later sign-ins land on `/login?access=denied`. Their vault roles
remain; reapproval restores access to those vaults, not the ended credentials.

`GET /v1/auth/oidc/start?confirm=1` confirms the current browser instead of
signing in (the provider is asked to sign the person in again), as the email
code and passkey confirmations below do.

`OIDC_SCOPES` adds scopes to request beyond `openid profile email`.

With `OIDC_RECHECK_URL` set, the provider stays the source of truth after sign-in. The
server keeps each person's refresh token (sealed with a key derived from `JWT_SECRET`) and,
every `OIDC_RECHECK_SECONDS` (default 900), refreshes it and calls that URL with the new
access token. If the provider refuses the refresh (`invalid_grant`) or the URL answers
`401` or `403`, the person is marked removed and their browser sessions, API keys and app
connections end, as if an admin had removed them. Network errors and other responses
leave access as it was and are tried again on the next round.

Bootstrap the first admin with `great-minds users admin --email …`. After
that, admins can change the server role for approved accounts in Settings → People.

#### GET /v1/auth/access

Auth: browser session of an admin.

Lists identities seen from the provider: `id`, `user_id` (null if not linked),
`name`, `email`, `access` (`pending`, `granted` or `denied`), `requested_at`,
`decided_at`, and `admin: true` for approved server admins (omitted otherwise).
Waiting people come first.

#### POST /v1/auth/access/:id

Auth: browser session of an admin.

Body `{"access": "granted" | "denied"}`. `204` on success; an admin cannot
remove themselves. Approval makes the account available immediately for a vault
owner to add. It does not create a vault membership. An approved person who
signs in without any vaults still gets a personal vault. Removing access also
removes any server admin role.

#### PATCH /v1/auth/access/:id

Auth: browser session of an admin.

Body `{"admin": boolean}`. Sets or clears the server admin role on an approved,
linked account. Returns `204`; `422` if the account is not eligible. Admins can’t
remove their own admin role (`403`). Changing this role does not change sign-in,
model access, or vault grants.

### Email code flow

The email code flow uses a one-time code sent by email.

#### POST /v1/auth/request-code

Auth: none.

Sends a one-time sign-in code to the given email address. The email is
normalized (trimmed and lowercased) before use. If a code was previously
issued for the same address and not yet used, it is invalidated.

Codes are six digits and expire after `AUTH_CODE_EXPIRY_MINUTES` (default 10).
Sending is limited so that neither an inbox nor the code space can be flooded:

| Limit | Value |
| --- | --- |
| Interval between codes for one email | 60 seconds |
| Codes for one email in any 24 hours | 10 |
| Codes requested from one client network in any hour | 30 |

Because each code accepts at most five wrong guesses, an account faces at most
50 guesses a day, and requesting new codes cannot reset that allowance. The
client network is the address the trusted edge proxy reports in the header
named by `CLIENT_IP_HEADER` (on Render, `cf-connecting-ip`), or the socket
address when that header is not configured or not present. IPv6 clients are
grouped by their `/64` prefix. Request records, including client addresses,
are kept for 24 hours, the longest limit window, and then removed by an hourly
sweep.

Request body (`RequestCodeInput`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `email` | `Email` | yes | Address to send the code to. |

Response: `204 No Content`.

Errors: `429 TooManyRequests` (see the limits above; the response carries a
`Retry-After` header and `retry_after_seconds`), `422 Validation`.

Example:

```json
{ "email": "user@example.com" }
```

#### POST /v1/auth/verify-code

Auth: none.

Exchanges a code for a browser session. The first time a given email
verifies a code, a user account is created. The code is single-use and expires. Only
one concurrent verification can consume it. Each code accepts five wrong
guesses; the fifth invalidates it, and the caller must request a new code.

Request body (`VerifyCodeInput`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `email` | `Email` | yes | Address the code was sent to. |
| `code` | `string` | yes | The one-time code. |

Response: `204 No Content` with a `Set-Cookie` header carrying the session.

Errors: `401 Unauthorized` (`"Invalid or expired code"`,
`"Incorrect code. 4 attempts left."` and so on,
`"Too many incorrect attempts. Request a new code."`, or
`"This account is being deleted"`), `422 Validation`.

### Signed-in browsers

#### GET /v1/auth/sessions

Auth: required (not an API key or OAuth token).

Lists the account's signed-in browsers, newest use first.

Response: `200` with `WebSessions`:

| Field | Type | Description |
| --- | --- | --- |
| `sessions` | array | `{ id, browser, created_at, last_used_at, current }` entries. `browser` is a label such as `"Firefox on macOS"`; `current` marks the browser making the request. |
| `confirmed_until` | ISO 8601 or `null` | Until when this browser may sign others out without confirming again. |

Errors: `401 Unauthorized`, `403 Forbidden` (API key or OAuth token).

#### POST /v1/auth/confirm/passkey

#### POST /v1/auth/confirm/code

Auth: browser session.

Confirms it's still the account holder, with a passkey assertion (same body as
`POST /v1/auth/passkeys/verify`) or an email code (`{ "code": "123456" }`, sent
with `POST /v1/auth/request-code`). Signing in also confirms. A confirmation
lasts ten minutes.

Response: `204 No Content`.

Errors: `401 Unauthorized` (wrong code or passkey, or a passkey of another
account), `403 Forbidden` (not a browser session, or an account with no email
for the code form), `422 Validation`.

#### DELETE /v1/auth/sessions/:id

Auth: browser session.

Signs a browser out. Signing out another browser needs a confirmation from the
last ten minutes; signing out the current browser does not, and also clears its
cookie.

Response: `204 No Content`.

Errors: `403 Forbidden` (not confirmed), `404 NotFound`, `422 Validation`.

#### POST /v1/auth/sessions/sign-out-others

Auth: browser session.

Signs every other browser out. Needs a confirmation from the last ten minutes.

Response: `204 No Content`.

Errors: `403 Forbidden` (not confirmed).

#### POST /v1/auth/logout

Auth: required.

Ends the current browser session and clears its cookie.

Response: `204 No Content`.

### Passkey authentication

Passkeys follow the WebAuthn ceremony. All `Base64Url` fields are
base64url-encoded binary values.

#### POST /v1/auth/passkeys/register-options

Auth: Browser session required. API keys are not accepted.

Starts passkey registration for the authenticated user.

No request body.

Response: `200` with a `PasskeyRegistrationOptions` object:

| Field | Type | Description |
| --- | --- | --- |
| `rp` | object | Relying party. `id` (optional string) and `name` (string). |
| `user` | object | `id` (Base64Url), `name` (string), `displayName` (string). |
| `challenge` | `Base64Url` | Challenge to sign. |
| `pubKeyCredParams` | array | `{alg: number, type: "public-key"}` entries. |
| `timeout` | number (optional) | Recommended ceremony timeout, in milliseconds. |
| `excludeCredentials` | array (optional) | `{id: Base64Url, type: "public-key", transports?: array}` entries already registered. |
| `authenticatorSelection` | object (optional) | `authenticatorAttachment` (`"cross-platform"` or `"platform"`), `residentKey` (`"discouraged"`, `"preferred"`, `"required"`), `requireResidentKey` (boolean), `userVerification` (`"discouraged"`, `"preferred"`, `"required"`). |
| `hints` | array (optional) | `"hybrid"`, `"security-key"`, `"client-device"`. |
| `attestation` | string (optional) | `"direct"`, `"enterprise"`, `"none"`. |
| `attestationFormats` | array (optional) | `"fido-u2f"`, `"packed"`, `"android-safetynet"`, `"android-key"`, `"tpm"`, `"apple"`, `"none"`. |
| `extensions` | object (optional) | Client extension inputs: `appid` (string), `credProps` (boolean), `hmacCreateSecret` (boolean), `minPinLength` (boolean). |

Errors: `401 Unauthorized`, `403 Forbidden` (API-key authentication).

#### POST /v1/auth/passkeys/register

Auth: Browser session required. API keys are not accepted.

Completes passkey registration. Sends the authenticator's response to the
server; the passkey is stored for the authenticated user.

Request body (`PasskeyRegistration`):

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Base64Url` | Credential id. |
| `rawId` | `Base64Url` | Raw credential id. |
| `type` | `"public-key"` | Always `"public-key"`. |
| `name` | string (non-empty, must contain non-whitespace) | Human-readable name for the passkey. |
| `response` | object | `clientDataJSON` (Base64Url), `attestationObject` (Base64Url), `authenticatorData` (Base64Url, optional), `transports` (array, optional), `publicKeyAlgorithm` (number, optional), `publicKey` (Base64Url, optional). |
| `authenticatorAttachment` | string (optional) | `"cross-platform"` or `"platform"`. |
| `clientExtensionResults` | object | `appid` (boolean, optional), `credProps` (`{rk?: boolean}`, optional), `hmacCreateSecret` (boolean, optional). |

Response: `201 Created` with a `Passkey`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Passkey id. |
| `name` | string | Display name. |
| `created_at` | ISO 8601 | Creation time. |
| `last_used_at` | ISO 8601 or `null` | Last use time (nullable). |
| `transports` | array | Subset of `"ble"`, `"cable"`, `"hybrid"`, `"internal"`, `"nfc"`, `"smart-card"`, `"usb"`. |

Errors: `401 Unauthorized`, `403 Forbidden` (API-key authentication), `422 Validation`.

#### POST /v1/auth/passkeys/options

Auth: none.

Starts passkey authentication. Returns the options to present to the
authenticator.

No request body.

Response: `200` with a `PasskeyAuthenticationOptions` object:

| Field | Type | Description |
| --- | --- | --- |
| `challenge` | `Base64Url` | Challenge to sign. |
| `timeout` | number (optional) | Recommended timeout in milliseconds. |
| `rpId` | string (optional) | Relying party id. |
| `allowCredentials` | array (optional) | `{id: Base64Url, type: "public-key", transports?: array}` entries the user may authenticate with. |
| `userVerification` | string (optional) | `"discouraged"`, `"preferred"`, `"required"`. |
| `hints` | array (optional) | `"hybrid"`, `"security-key"`, `"client-device"`. |
| `extensions` | object (optional) | Client extension inputs (same shape as registration). |

Errors: none.

#### POST /v1/auth/passkeys/verify

Auth: none.

Completes passkey authentication and starts a browser session. If the passkey
belongs to an existing user, that user is authenticated; otherwise a new
account is created and the passkey is registered.

Request body (`PasskeyAuthentication`):

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Base64Url` | Credential id. |
| `rawId` | `Base64Url` | Raw credential id. |
| `type` | `"public-key"` | Always `"public-key"`. |
| `response` | object | `clientDataJSON` (Base64Url), `authenticatorData` (Base64Url), `signature` (Base64Url), `userHandle` (Base64Url, optional). |
| `authenticatorAttachment` | string (optional) | `"cross-platform"` or `"platform"`. |
| `clientExtensionResults` | object | Same shape as registration. |

Response: `204 No Content` with a `Set-Cookie` header carrying the session.

Errors: `401 Unauthorized` (signature verification failed), `422 Validation`.

#### GET /v1/auth/passkeys

Auth: required.

Lists the authenticated user's passkeys.

Response: `200` with an array of `Passkey` objects (shape above). Passkeys
are listed newest first.

Errors: `401 Unauthorized`.

#### DELETE /v1/auth/passkeys/:id

Auth: required.

Deletes a passkey.

Path parameters: `id` (`Uuid`).

Response: `204 No Content`.

Errors: `404 NotFound`, `422 Validation`.

### OAuth

The server runs its own OAuth 2.0 authorization server (oidc-provider) at
`/v1/oauth`, for the `gm` command line and MCP clients.

- **Scopes:** `read`, `ask`, `change`. `read` is always granted; `ask` and
  `change` only when requested. They limit the token like an API key's
  `can_ask` / `can_change`.
- **Response types:** only `code` (no implicit or hybrid flows).
- **Lifetimes:** access tokens last one hour. Refresh tokens rotate on every
  use and expire after 90 days unused, so a sign-in lasts until it is revoked or
  left unused for 90 days. Replaying a rotated refresh token revokes the
  sign-in.
- **Audiences:** tokens for the command line are issued for `<origin>/v1` and
  are accepted by the whole API, including `/v1/mcp`. Tokens for MCP clients are
  issued for `<origin>/v1/mcp` and are accepted only there.
- **Discovery:** `GET /.well-known/oauth-authorization-server/v1/oauth`
  (RFC 8414) and `/v1/oauth/.well-known/openid-configuration` list the
  registration (RFC 7591), authorization (code + PKCE S256), device
  authorization (RFC 8628), token, revocation (RFC 7009) and JWKS endpoints.
  `GET /.well-known/oauth-protected-resource/v1/mcp` and `/v1` (RFC 9728)
  describe the two resources. An unsigned `/v1/mcp` request returns `401` with
  `WWW-Authenticate: Bearer realm="great-minds", resource_metadata="…", scope="read ask change"`.
- **Command line:** the public client `gm-cli` uses the device flow. `POST
  /v1/oauth/device/auth` with `client_id=gm-cli`, `scope`, and optionally
  `computer` (up to 100 characters, shown on the approval page) returns a user
  code and `verification_uri_complete`. The verification page hands the code
  to the web app's approval page; afterwards the browser lands on the web
  app's `/cli` page with `status=approved`, `cancelled` or
  `error&reason=not_found|expired|used`. Starting registrations and device
  sign-ins is limited to 30 per hour per network (`429`).
- **Approval:** authorization and device sign-ins redirect the browser to the
  web app's `/oauth` page, which shows the client, the code and computer (device
  flow) or return address (code flow), and the access requested. The page calls:

#### GET /v1/auth/oauth/:uid/request

Auth: session. Requires the interaction cookie set by the authorization request
in the same browser.

Response: `200` with `{ "client_name": string | null, "redirect_host": string | null,
"user_code": string | null, "computer": string | null, "can_ask": boolean,
"can_change": boolean }`.

Errors: `403 Forbidden` (limited credential), `404 NotFound` (expired, or started in another browser).

#### POST /v1/auth/oauth/:uid/decision

Auth: session, with the same interaction cookie.

Request: `{ "approve": boolean, "can_ask"?: boolean, "can_change"?: boolean }`.
Reading is always granted on approval. Asking and changing are granted only when
the app requested them and the matching field is `true`; both default to off.

Response: `200` with `{ "redirect_to": "<authorization server resume URL>" }`;
the browser follows it back to the client with a code (or to `/cli`), or with
`access_denied`.

Errors: `403 Forbidden` (limited credential, or the request belongs to another
account), `404 NotFound`.

#### GET /v1/auth/connections

Auth: session (not a limited credential).

Response: `200` with the signed-in apps (connected apps) of the caller, newest
first: `[{ "grant_id": string, "client_name": string | null, "computer": string |
null, "can_ask": boolean, "can_change": boolean, "created_at": "<timestamp>",
"last_used_at": "<timestamp>" | null }]`. `last_used_at` is updated at most once
a minute. A sign-in unused for 90 days is removed.

Errors: `401 Unauthorized`, `403 Forbidden` (limited credential).

#### DELETE /v1/auth/connections/:grant_id

Auth: session (not a limited credential).

Revokes the sign-in: its grant, access and refresh tokens are deleted, so the
app is signed out at once.

Response: `204`.

Errors: `401 Unauthorized`, `403 Forbidden` (limited credential), `404 NotFound`
(not one of the caller's apps).

Signing keys are generated on first start and stored in the vault database,
encrypted with a key derived from `JWT_SECRET`; cookie keys are derived from it
too.

### Sign-in links

A signed-in session can create a single-use link that signs a browser in
as the same account; `gm open` uses this. API keys cannot create links.

#### POST /v1/auth/links

Auth: session or local owner (not an API key).

Response: `201` with `{ "url": "<web app>/login#link=<code>", "expires_at": "<timestamp>" }`.
The link works once and expires after two minutes. Only a hash of the
code is stored.

Errors: `401 Unauthorized`, `403 Forbidden` (API key).

#### POST /v1/auth/links/redeem

Auth: none.

Request: `{ "code": "<code from the link>" }`.

Response: `204 No Content` with a session cookie, as from the email code flow.

Errors: `401 Unauthorized` (expired, already used or unknown), `422 Validation`.

### API keys

API keys are the recommended credential for scripts and wrapper services.
They are shown in full exactly once, at creation time.

#### POST /v1/auth/api-keys

Auth: required.

Creates an API key.

Request body (`ApiKeyCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `label` | string | yes | A human-readable label for the key. |

Response: `201 Created` with an `ApiKeyWithSecret`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Key id (used for deletion). |
| `label` | string | The label supplied at creation. |
| `created_at` | ISO 8601 | Creation time. |
| `revoked` | boolean | `false` at creation. |
| `raw_key` | string | The full key, prefixed with `gm_`. This is the only time the raw key is returned; store it securely. |

Example:

```json
{
  "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "label": "automation",
  "created_at": "2025-06-01T12:34:56.789Z",
  "revoked": false,
  "raw_key": "gm_ab12..."
}
```

Errors: `422 Validation`.

#### GET /v1/auth/api-keys

Auth: required.

Lists the authenticated user's API keys. The `raw_key` is never included in
list responses.

Response: `200` with an array of `ApiKey` objects (`id`, `label`,
`created_at`, `revoked`), newest first.

Errors: `401 Unauthorized`.

#### DELETE /v1/auth/api-keys/:key_id

Auth: required.

Revokes an API key. Revoked keys stop working immediately.

Path parameters: `key_id` (`Uuid`).

Response: `204 No Content`.

Errors: `404 NotFound`, `422 Validation`.

### Account deletion

#### DELETE /v1/auth/me

Auth: required.

Permanently deletes the authenticated user's account, all vaults they own,
their conversations and personal references in every vault, and all stored
content. Other members' conversations in the deleted vaults are kept for
those members. This cannot be undone.

The deletion is recorded first, in the same transaction that marks every vault
the user owns at that moment as being deleted. From then on the account cannot
sign in or use existing sessions, tokens or API keys, and its vaults are
inaccessible. Stored content and rows are then removed; if that cleanup is
interrupted, a background reconciler finishes it. Ownership transfers are
ordered against the deletion: a vault transferred to the user before the
deletion is recorded is deleted with the account, a vault transferred away
first is kept by its new owner, and a transfer to the user after the deletion
is recorded is refused.

Request body (`AccountDeleteRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `confirm` | `"DELETE"` | yes | Must be the literal string `"DELETE"`. |

Response: `204 No Content`.

Errors: `404 NotFound`, `422 Validation`.

## Errors

All error responses are JSON objects with two fields:

| Field | Type | Description |
| --- | --- | --- |
| `_tag` | string | The error tag (see table below). |
| `detail` | string | A human-readable description. |

Example:

```json
{ "_tag": "NotFound", "detail": "Vault not found" }
```

The `_tag` value maps to the HTTP status code as follows:

| `_tag` | HTTP status | Meaning |
| --- | --- | --- |
| `Unauthorized` | `401` | Missing, invalid, or expired credentials. |
| `Forbidden` | `403` | The authenticated user may not perform this action (no access, wrong role, or credential kind not accepted). |
| `NotFound` | `404` | The referenced resource does not exist or is not visible to the user. |
| `BadRequest` | `400` | The request is malformed or semantically invalid. |
| `Conflict` | `409` | The request conflicts with the current state of a resource (for example, an id already in use by a different request). |
| `Validation` | `422` | Request body, query, path, or header failed schema validation. |
| `TooManyRequests` | `429` | A rate limit applies. The body also carries `retry_after_seconds`, and the response has a matching `Retry-After` header. |
| `ServiceUnavailable` | `503` | A required upstream service is not available. |

Each endpoint section lists the tags that endpoint can return, using the
short names above. Two additional notes apply globally:

- Schema validation failures for path parameters produce detail
  `"Invalid path parameter"`; for query parameters
  `"Invalid query parameters"`; for request bodies `"Invalid request body"`;
  for headers `"Invalid request headers"`.
- An unexpected server fault returns `500` with body
  `{"detail": "Internal Server Error"}`. The `500` status is not part of any
  endpoint's declared error list, but can occur.

## Pagination

Endpoints that return collections accept two query parameters:

| Parameter | Type | Default | Constraint |
| --- | --- | --- | --- |
| `limit` | integer (string form) | `50` | `0 <= limit <= 200` |
| `offset` | integer (string form) | `0` | `offset >= 0` |

Both parameters are supplied as query strings; the server parses them as
integers. A `limit` above `200` is rejected with `422 Validation`.

The standard page envelope is:

```json
{
  "items": [ ... ],
  "pagination": {
    "limit": 50,
    "offset": 0,
    "total": 137
  }
}
```

| Field | Type | Description |
| --- | --- | --- |
| `items` | array | The page of resources. |
| `pagination.limit` | number | The limit applied to this page. |
| `pagination.offset` | number | The offset applied to this page. |
| `pagination.total` | number | The total number of matching resources across all pages (not just this page). |

One collection extends the envelope: `GET /v1/vaults` adds a `roles` object
mapping each vault id to the caller's role in that vault, documented in its
section below.

## Endpoint reference

### Auth

All auth endpoints are documented in full under [Authentication](#authentication).

### Meta

#### GET /v1/health

Auth: none.

Liveness check for the versioned API surface.

Response: `200` with:

```json
{ "status": "ok", "release": "<40-character commit>" }
```

`release` is the commit the running build was made from. It is present on a release image and
absent when the server runs from source.

Errors: none.

In addition to the versioned endpoint above, the server exposes the same
check at two unversioned routes for load balancers and process supervisors:

- `GET /health`
- `GET /`

Both return `200` with the same `{"status": "ok"}` body.

### Refs

References are personal collections of external URLs saved by a user. They
live under `/v1/me/refs` and are scoped to the authenticated user; they are
not part of any vault. A reference resolves to a document (an article saved
from a URL). All refs endpoints require authentication.

#### POST /v1/me/refs

Auth: required.

Saves a URL as a reference. The URL is canonicalized by the server before it
is stored.

Request body (`ReferenceCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `url` | string | yes | The URL to save. |

Response: `201 Created` with a `ReferenceDetail`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Reference id. |
| `file_path` | string | The document path the reference resolves to. |
| `title` | string or `null` | Display title; `null` until set. |
| `url` | string or `null` | The canonical URL. |
| `origin` | string or `null` | Origin annotation, if any. |
| `author` | string or `null` | Author, when known. |
| `published` | string or `null` | Publication date, when known. |
| `created_at` | ISO 8601 | Creation time. |
| `updated_at` | ISO 8601 | Last update time. |

If the URL is already saved as a reference, the server returns `200` with the
existing `ReferenceDetail` instead of `201`.

Errors: `400 BadRequest`, `422 Validation`.

#### GET /v1/me/refs

Auth: required.

Lists the authenticated user's references, newest first.

Query parameters: `limit`, `offset` (see [Pagination](#pagination)); optional `search` (at most 200 characters), a case-insensitive substring matched against title, author, origin and URL. `pagination.total` counts the matches.

Response: `200` with a `ReferencePage` (standard page envelope of
`ReferenceDetail`-overview objects; each item has the same fields as the
detail above).

Errors: `422 Validation`.

#### GET /v1/me/refs/doc

Auth: required.

Resolves a document path to the reference that produced it and returns the
document body.

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | yes | The document path to resolve. |

Response: `200` with a `ReferenceDocumentResponse`:

```json
{
  "reference": {
    "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
    "file_path": "raw/articles/some-article.md",
    "title": "Some Article",
    "url": "https://example.com/article",
    "origin": null,
    "author": null,
    "published": null,
    "created_at": "2025-06-01T12:34:56.789Z",
    "updated_at": "2025-06-01T12:34:56.789Z"
  },
  "body": "# Some Article\n\nBody text..."
}
```

| Field | Type | Description |
| --- | --- | --- |
| `reference` | object | The `ReferenceOverview` for the resolved document. |
| `body` | string | The full document body. |

Errors: `400 BadRequest`, `404 NotFound`, `422 Validation`.

#### DELETE /v1/me/refs/:reference_id

Auth: required.

Deletes a reference.

Path parameters: `reference_id` (`Uuid`).

Response: `204 No Content`.

Errors: `400 BadRequest`, `404 NotFound`, `422 Validation`.

#### PATCH /v1/me/refs/:reference_id

Auth: required.

Updates a reference's title.

Path parameters: `reference_id` (`Uuid`).

Request body (`ReferenceUpdate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `title` | string or `null` | yes | The new title. Pass `null` to clear the title back to none. |

Response: `200` with a `ReferenceDetail`.

Errors: `400 BadRequest`, `404 NotFound`, `422 Validation`.

### Vaults

Vaults are the top-level containers for knowledge. Every endpoint in this
group requires authentication. Members of a vault hold one of three roles:
`owner`, `editor`, or `viewer`. `owner_id` is the only record of ownership:
the owner is the member it names, and every other member is an `editor` or
`viewer`. The database stores only `editor` and `viewer` memberships and
requires the owner to be a member, so a vault cannot have two owners or an
owner outside its membership. Ownership changes only through
[transfer](#post-v1vaultsvault_idtransfer-ownership).

A vault that is being deleted is no longer accessible: member requests fail
with `403 Forbidden` (`"This vault is being deleted"`) and it no longer
appears in vault lists.

#### GET /v1/vaults

Auth: required.

Lists the vaults the authenticated user belongs to, newest first.

Query parameters: `limit`, `offset` (see [Pagination](#pagination)).

Response: `200` with a `VaultPage`:

```json
{
  "items": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "name": "Research",
      "owner_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
      "created_at": "2025-06-01T12:34:56.789Z"
    }
  ],
  "pagination": { "limit": 50, "offset": 0, "total": 2 },
  "roles": {
    "3fa85f64-5717-4562-b3fc-2c963f66afa6": "owner",
    "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d": "viewer"
  }
}
```

Each `items` entry is a `Vault`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Vault id. |
| `name` | string | Vault name. |
| `owner_id` | `Uuid` | Id of the vault owner. |
| `created_at` | ISO 8601 | Creation time. |

`roles` is a record keyed by vault id, whose values are the caller's role
(`"owner"`, `"editor"`, or `"viewer"`) in that vault. The record contains an
entry for every vault in `items`.

Errors: `422 Validation`.

#### POST /v1/vaults

Auth: required.

Creates a vault. The creator becomes the `owner`.

Request body (`VaultCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `name` | string | yes | Vault name. |
| `thematic_hint` | string | no | A short thematic description used to guide vault curation. |
| `kinds` | array of string | no | Content kinds the vault will hold. |

Response: `201 Created` with a `Vault` (shape above).

Errors: `422 Validation`.

#### POST /v1/vaults/draft-hint

Auth: required.

Drafts a thematic hint for a vault from a free-form description. Useful for
surfacing a suggested hint to the user before creating or configuring a
vault.

Request body (`DraftHintRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `description` | string | yes | Free-form description of the vault's subject matter. |

Response: `200` with a `DraftHintResponse`:

```json
{ "thematic_hint": "20th-century political economy" }
```

Errors: `400 BadRequest`, `503 ServiceUnavailable`, `422 Validation`.

#### GET /v1/vaults/:vault_id

Auth: required.

Returns a vault's details.

Path parameters: `vault_id` (`Uuid`).

Response: `200` with a `VaultDetail` (a `Vault` plus):

| Field | Type | Description |
| --- | --- | --- |
| `role` | `"owner"` \| `"editor"` \| `"viewer"` | The caller's role in the vault. |
| `member_count` | number | Number of members. |
| `article_count` | number | Number of current articles, counted like the [wiki list](#get-v1vaultsvault_idwiki): archived articles and the generated index are excluded. |

Errors: `403 Forbidden`, `422 Validation`.

#### PATCH /v1/vaults/:vault_id

**Auth:** Vault owner.

Rename the vault with `{ "name": "Research Library" }`. Surrounding whitespace
is trimmed; an empty name is rejected (`422`). Returns `204 No Content`.
The vault ID, membership, documents, articles, and conversations are unchanged.
Former owners and vaults being deleted cannot rename (`403`).

#### GET /v1/vaults/:vault_id/config

Auth: required.

Returns the vault's curation configuration.

Path parameters: `vault_id` (`Uuid`).

Response: `200` with a `VaultConfig`:

| Field | Type | Description |
| --- | --- | --- |
| `thematic_hint` | string | The vault's thematic hint. |
| `guidance` | string | The owner's guidance: what this collection is and how to work with it. Given to Great Minds' Ask and to MCP clients through `read_vault_config`. Empty when unset. |
| `kinds` | array of string | Content kinds. |

Errors: `403 Forbidden`, `422 Validation`.

#### PATCH /v1/vaults/:vault_id/config

Auth: required.

Updates the vault's curation configuration. Only supplied fields are
changed.

Path parameters: `vault_id` (`Uuid`).

Request body (`VaultConfigUpdate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `thematic_hint` | string | no | New thematic hint. |
| `guidance` | string | no | New guidance; an empty string removes it. |
| `kinds` | array of string | no | New content kinds. |

Response: `200` with the updated `VaultConfig`.

Errors: `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/members

Auth: required.

Lists the vault's members, owner first and remaining members by email.
Only the vault owner can list members.

Path parameters: `vault_id` (`Uuid`).

Query parameters: `limit`, `offset` (see [Pagination](#pagination)).

Response: `200` with a `MemberPage` (standard page envelope). Each item is a
`MemberWithEmail`:

| Field | Type | Description |
| --- | --- | --- |
| `user_id` | `Uuid` | Member's user id. |
| `email` | `Email` or null | Member's account email. |
| `name` | string, optional | Display name from the sign-in provider, when known. |
| `role` | `"owner"` \| `"editor"` \| `"viewer"` | Member's role. |

Errors: `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/member-candidates

Auth: vault owner using a browser session or local access.

Lists existing accounts eligible to join this vault, excluding its current
members. On an OIDC server these are approved accounts; on other servers an
exact `email` lookup is required instead of listing all accounts. `email` is a
filter, not an invitation. The standard `limit` and `offset` apply.

Response: `200` with a page of `MemberAccount` items (`user_id`, `email`, and
optional `name`). Errors: `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/members

Auth: vault owner using a browser session or local access. Server admin alone
is insufficient.

Adds an existing eligible account. It does not create or admit an account,
send mail, or change an existing member's role. The same grant is shown in
**Settings → People** for admins who own the vault and in **Vault → Members**.

Request body (`MembershipAdd`): `user_id` (`Uuid`) and `role` (`"editor"` or
`"viewer"`), both required. The former email payload is no longer accepted.

Response: `201 Created` with a `MemberWithEmail`.

Errors: `400 BadRequest` (account is not eligible), `403 Forbidden`,
`422 Validation`.

#### PUT /v1/vaults/:vault_id/members/:member_user_id

Auth: required.

Changes a member's role. The owner's role cannot be changed here.

Path parameters: `vault_id` (`Uuid`), `member_user_id` (`Uuid`).

Request body (`MembershipUpdate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `role` | `"editor"` \| `"viewer"` | yes | New role. `owner` is granted only by transfer. |

Response: `200` with the updated `MemberWithEmail`.

Errors: `400 BadRequest` (the member is the owner), `403 Forbidden`,
`404 NotFound`, `422 Validation`.

#### DELETE /v1/vaults/:vault_id/members/:member_user_id

Auth: required.

Removes a member from the vault. The owner cannot be removed.

Path parameters: `vault_id` (`Uuid`), `member_user_id` (`Uuid`).

Response: `204 No Content`.

Errors: `400 BadRequest` (the member is the owner), `403 Forbidden`,
`404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/transfer-ownership

Auth: required.

Transfers vault ownership to another member. The previous owner becomes an
`editor`. Concurrent transfers are serialized: once one succeeds, the others
fail with `403` because their caller is no longer the owner. Transfers are
also ordered against vault and account deletion (see
[account deletion](#delete-v1authme)): a vault that is being deleted cannot be
transferred (`403`), and ownership can pass only to a member who still has
server access (`400` otherwise).

Path parameters: `vault_id` (`Uuid`).

Request body (`OwnershipTransfer`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `new_owner_user_id` | `Uuid` | yes | User id of the new owner. |

Response: `204 No Content`.

Errors: `400 BadRequest` (the new owner is the caller, not a member, or no
longer has server access), `403 Forbidden` (not the owner, or the vault is being
deleted), `422 Validation`.

#### DELETE /v1/vaults/:vault_id

Auth: required.

Deletes the vault and all content in it. The deletion is recorded before any
content is removed, so the vault becomes inaccessible immediately; content
and rows are then removed, and a background reconciler finishes the cleanup if
it is interrupted. Repeating the request while cleanup is still underway
succeeds.

Conversations are not vault content: each member keeps the conversations they
asked in the vault and can still read, export and delete them. Follow-ups are
refused, a reply in progress is stopped with its partial answer saved, and
share links to those conversations are removed.

Path parameters: `vault_id` (`Uuid`).

Response: `204 No Content`.

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

### Wiki

The wiki is the curated article layer of a vault. Articles are addressed by
`file_path` and have stable `slug`s. All wiki endpoints require
authentication.

#### GET /v1/vaults/:vault_id/wiki

Auth: required.

Lists wiki articles, with optional filtering. Articles are returned in
ascending title order (case-insensitive).

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Page size (see [Pagination](#pagination)). |
| `offset` | integer | no | Page offset. |
| `run` | `Uuid` | no | Restrict to articles created by the given pipeline run. |
| `contains` | string | no | Substring filter on article content. |
| `tag` | string | no | Restrict to articles with the given tag. |

Response: `200` with a `WikiArticlePage` (standard page envelope). Each item
is a `WikiArticleOverview`:

| Field | Type | Description |
| --- | --- | --- |
| `file_path` | string | Article path in the vault. |
| `title` | string | Article title. |
| `precis` | string | Short summary. |
| `updated_at` | ISO 8601 or `null` | Last update time (nullable). |
| `slug` | string | Stable slug used in links. |

Errors: `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/wiki/contents

Auth: required.

Returns every live wiki article for the Library contents page in one response,
without pagination.

Path parameters: `vault_id` (`Uuid`).

Response: `200` with a `WikiContents` object:

| Field | Type | Description |
| --- | --- | --- |
| `articles` | array of `WikiArticleOverview` | Every live article, in ascending title order (case-insensitive). |
| `start_here` | array of `WikiArticleOverview` | Up to 8 articles with the most incoming links from live articles. |

Errors: `403 Forbidden`.

#### GET /v1/vaults/:vault_id/wiki/recent

Auth: required.

Lists recently updated wiki articles.

Path parameters: `vault_id` (`Uuid`).

Query parameters: `limit`, `offset` (see [Pagination](#pagination)).

Response: `200` with a `WikiArticlePage` (same item shape as above).

Errors: `403 Forbidden`, `422 Validation`.

### Sources

Sources are the raw ingested documents of a vault (files, fetched web pages,
and other origin material). All sources endpoints require authentication.

#### GET /v1/vaults/:vault_id/raw/sources

Auth: required.

Lists source documents with optional filtering and facet counts.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Page size (see [Pagination](#pagination)). |
| `offset` | integer | no | Page offset. |
| `source_type` | string | no | Restrict to a source type. |
| `search` | string | no | Free-text search over sources. |
| `tag` | string | no | Restrict to sources with the given tag. |

Response: `200` with a `SourceDocumentPage`:

```json
{
  "items": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "file_path": "raw/books/capital.md",
      "source_type": "upload",
      "title": "Capital",
      "author": "Karl Marx",
      "published_date": "1867",
      "url": null,
      "origin": "library",
      "genre": null,
      "precis": "A critique of political economy.",
      "tags": ["economics", "theory"],
      "derived_extras": {},
      "updated_at": "2025-06-01T12:34:56.789Z"
    }
  ],
  "pagination": { "limit": 50, "offset": 0, "total": 1 }
}
```

Each item is a `SourceDocumentSummary`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Source id. |
| `file_path` | string | Source path. |
| `source_type` | string | Type of source. |
| `title` | string or `null` | Title, when known. |
| `author` | string or `null` | Author, when known. |
| `published_date` | string or `null` | Publication date, when known. |
| `url` | string or `null` | Origin URL, when applicable. |
| `origin` | string or `null` | Origin annotation. |
| `genre` | string or `null` | Genre, when known. |
| `precis` | string or `null` | Summary, when available. |
| `tags` | array of string | Assigned tags. |
| `derived_extras` | object | Extra derived metadata. |
| `updated_at` | ISO 8601 or `null` | Last update time. |

Errors: `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/raw/sources/query

Auth: required; read access to the vault.

Filters source metadata using `SourceQuery`. All body fields are optional: `tags` (all must match), `author`, `genre`, `date_from`, `date_to`, `fields` (vault-defined metadata name/value pairs), `sort` (`date`, `date_desc`, `title`), `limit` (1–200, default 50), and `offset` (default 0). Dates accept `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` precision. Like the catalog endpoint above, the response is an `items`/`pagination` page.

The same operation is available as `gm sources` and MCP `query_sources`. It reads metadata without invoking a model.

#### GET /v1/vaults/:vault_id/raw/sources/:source_id

Auth: required.

Reads a source document and its body.

Path parameters: `vault_id` (`Uuid`), `source_id` (`Uuid`).

Response: `200` with a `DocResponse`:

```json
{
  "article": {
    "kind": "source",
    "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "vault_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
    "file_path": "raw/books/capital.md",
    "body_hash": "a3f5...",
    "source_type": "upload",
    "etag": null,
    "url": null,
    "canonical_url": null,
    "origin": null,
    "provenance_session_id": null,
    "provenance_exchange_id": null,
    "provenance_session_query": null,
    "provenance_source_doc_path": null,
    "provenance_source_anchor": null,
    "provenance_source_paragraph_index": null,
    "provenance_anchored_to": null,
    "provenance_anchored_section": null,
    "provenance_intent": null,
    "title": "Capital",
    "precis": "A critique of political economy.",
    "author": "Karl Marx",
    "published_date": "1867",
    "genre": null,
    "tags": ["economics"],
    "derived_extras": {},
    "created_at": "2025-06-01T12:34:56.789Z",
    "updated_at": "2025-06-01T12:34:56.789Z"
  },
  "body": "# Capital\n\n...",
  "archived": false,
  "superseded_by": null
}
```

`article` is a union discriminated by `kind`:

- `kind: "source"` - a `SourceDocument`. Fields as in the example above;
  the `provenance_*` fields describe how the source was captured (which
  session and exchange produced it), and are `null` when not applicable.
- `kind: "wiki"` - a `WikiArticle`, documented under [Documents](#documents).

Top-level fields:

| Field | Type | Description |
| --- | --- | --- |
| `article` | object | The article metadata. |
| `body` | string | Full document body. |
| `archived` | boolean | `true` if the document has been archived. |
| `superseded_by` | string or `null` | Path of the document that superseded this one, if any. |

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### DELETE /v1/vaults/:vault_id/raw/sources/:source_id

Auth: required.

Deletes a source document.

Path parameters: `vault_id` (`Uuid`), `source_id` (`Uuid`).

Response: `204 No Content`.

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/raw/sources/:source_id/deletion-request

Auth: required.

Requests deletion of a source document. Depending on the caller's role this
either deletes the source directly or creates a deletion proposal for review.

Path parameters: `vault_id` (`Uuid`), `source_id` (`Uuid`).

No request body.

Response: `201 Created` with a `Proposal` (shape documented under
[Proposals](#proposals)).

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `409 Conflict`,
`422 Validation`.

### Proposals

Proposals carry content changes (new articles, source deletions, and so on)
through a review workflow before they are applied to a vault. A proposal is
either `pending`, `approved`, or `rejected`. All proposals endpoints require
authentication.

Recording a review decision and applying it are separate steps: the decision
is stored durably first, then applied to the vault; if applying is interrupted,
a background reconciler finishes it. `application` reports where an approval
stands:

| `application` | Meaning |
| --- | --- |
| `null` | Pending, rejected, or approved before application tracking existed. |
| `"applying"` | Approved; the approved content is still being written to the vault. |
| `"applied"` | Approved and applied. |
| `"not_applied"` | Approved, but the source it targets was deleted before the approval could be applied, so nothing was written. A deleted source is never brought back by an older proposal. |

`source_deleted` is `true` when the source lifetime the proposal targets has
ended. A pending proposal in that state can only be rejected.

#### GET /v1/vaults/:vault_id/proposals

Auth: required.

Lists proposals, newest first, optionally filtered by status.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Page size (see [Pagination](#pagination)). |
| `offset` | integer | no | Page offset. |
| `status` | `"pending"` \| `"approved"` \| `"rejected"` | no | Filter by status. |

Response: `200` with a `ProposalPage` (standard page envelope). Each item is
a `ProposalOverview`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Proposal id. |
| `vault_id` | `Uuid` | Vault the proposal belongs to. |
| `status` | `"pending"` \| `"approved"` \| `"rejected"` | Review status. |
| `application` | `"applying"` \| `"applied"` \| `"not_applied"` or `null` | Progress of an approval (see above). |
| `source_deleted` | boolean | Whether the targeted source was deleted after the proposal was submitted. |
| `title` | string or `null` | Proposal title (nullable). |
| `content_type` | string | Type of content the proposal carries. |
| `created_at` | ISO 8601 | Creation time. |

Errors: `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/proposals

Auth: required.

Creates a proposal.

Path parameters: `vault_id` (`Uuid`).

Request body (`ProposalCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `content` | string | yes | The proposed content (markdown). |
| `content_type` | string | no | Content type. |
| `title` | string | no | Proposal title. |
| `author` | string | no | Author attribution. |

Response: `201 Created` with a `Proposal`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Proposal id. |
| `vault_id` | `Uuid` | Vault id. |
| `status` | `"pending"` \| `"approved"` \| `"rejected"` | Starts as `"pending"`. |
| `application` | `"applying"` \| `"applied"` \| `"not_applied"` or `null` | Progress of an approval. |
| `source_deleted` | boolean | Whether the targeted source was deleted after submission. |
| `title` | string or `null` | Title. |
| `content_type` | string | Content type. |
| `created_at` | ISO 8601 | Creation time. |
| `user_id` | `Uuid` | Proposing user. |
| `author` | string or `null` | Author attribution. |
| `dest_path` | string | Destination path the content would be written to. |
| `source_id` | `Uuid` | Related source document id. |

Errors: `400 BadRequest`, `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/proposals/:proposal_id

Auth: required.

Reads a single proposal.

Path parameters: `vault_id` (`Uuid`), `proposal_id` (`Uuid`).

Response: `200` with a `Proposal` (shape above).

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### PATCH /v1/vaults/:vault_id/proposals/:proposal_id

Auth: required.

Reviews a proposal: approves or rejects it. Approved proposals are applied
to the vault; rejected proposals are closed. Exactly one decision is accepted
per proposal. Repeating the accepted decision (for example, a retry after a
lost response) returns `200` with the current proposal and resumes applying it
if needed; the opposite decision returns `409 Conflict`. The returned status
is the accepted decision even when `application` is still `"applying"`.
Approving a pending proposal whose source was deleted after submission returns
`409 Conflict`; reject it instead.

Path parameters: `vault_id` (`Uuid`), `proposal_id` (`Uuid`).

Request body (`ProposalUpdate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `status` | `"approved"` \| `"rejected"` | yes | The review decision. |

Response: `200` with the updated `Proposal`.

Errors: `403 Forbidden`, `404 NotFound`, `409 Conflict`, `422 Validation`.

### Ingest

Ingest endpoints bring content into a vault: raw markdown, saved references,
user suggestions, and file batches. All ingest endpoints require
authentication.

#### POST /v1/vaults/:vault_id/ingest

Auth: required.

Ingests a raw markdown document directly into a vault.

Path parameters: `vault_id` (`Uuid`).

Request body (`RawSource`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `content` | string | yes | The markdown content. |
| `dest` | `RawSourcePath` | yes | Destination path. Must match `raw/<dir>/<name>.md`. |
| `origin` | string | no | Origin annotation. |

Response: `201 Created` with an `IngestedDocument`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | The source document id. |
| `file_path` | string | The path the document was written to. |

Errors: `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/ingest/reference

Auth: required.

Promotes a saved personal reference into the vault as a source document.

Path parameters: `vault_id` (`Uuid`).

Request body (`ReferencePromote`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | yes | The reference's document path (as returned by `GET /v1/me/refs/doc` or the reference list). |

Response: `201 Created` with an `IngestedDocument`. If the reference has
already been promoted into this vault, the server returns `200` with the
existing `IngestedDocument` instead.

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/ingest/user-suggestion

Auth: required.

Stores a reader's suggestion about a passage of a vault document as a new user
source; an editor's suggestion becomes a review proposal instead. When
`anchored_section` is given, the stored note quotes it above the suggestion
text, so extraction sees what the suggestion responds to.

Path parameters: `vault_id` (`Uuid`).

Request body (`UserSuggestion`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `body` | string | yes | The suggestion text. |
| `anchored_to` | string | no | Document the suggestion is anchored to. Defaults to `""`. |
| `anchored_section` | string | no | The passage the suggestion responds to. Defaults to `""`. |

Response: `201 Created` with a `UserSuggestionResult`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | The affected document id. |
| `file_path` | string | The affected document path. |
| `mode` | `"ingested"` \| `"proposed"` | `"ingested"` when the suggestion was applied directly; `"proposed"` when it was turned into a proposal. |

Errors: `400 BadRequest`, `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/file-ingests/check-dupes

Auth: required.

Checks which file hashes are already present in the vault. Use this before
uploading a batch to skip files the vault already has.

Path parameters: `vault_id` (`Uuid`).

Request body (`CheckDupesRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `client_hashes` | array of `FileFingerprint` | yes | Hashes to check. |

Response: `200` with a `CheckDupesResponse`:

```json
{ "existing": ["a3f5...", "b7c9..."] }
```

`existing` lists the subset of `client_hashes` already stored in the vault.

Errors: `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/file-ingests

Auth: required.

Creates a file ingest batch. The client supplies a batch id (for
idempotency) and a manifest of files. After creation, each file is uploaded
to the raw upload route (see [Raw file upload route](#raw-file-upload-route)),
then the batch is committed.

Path parameters: `vault_id` (`Uuid`).

Request body (`FileIngestBatchCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `batch_id` | `Uuid` | yes | Client-chosen batch id. |
| `files` | array | yes | File manifest entries, each: `name` (non-empty string), `size` (non-negative integer), `hash` (`FileFingerprint`, the SHA-256 of the file bytes), `mimetype` (string, optional). |

Response: `201 Created` with a `FileIngestBatch`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Batch id (equals the supplied `batch_id`). |
| `vault_id` | `Uuid` | Vault id. |
| `created_by` | `Uuid` | Creating user. |
| `status` | `"uploading"` \| `"processing"` \| `"completed"` \| `"failed"` \| `"cancelled"` | Batch lifecycle status. |
| `error` | string or `null` | Error detail when failed. |
| `expires_at` | ISO 8601 | Time after which an uncommitted batch expires. |
| `files` | array | Per-file entries: `name`, `size`, `hash`, `mimetype`, `status` (`"pending"` \| `"uploaded"` \| `"processing"` \| `"completed"` \| `"failed"` \| `"cancelled"`), `error` (string or `null`), `source_id` (`Uuid` or `null`). `source_id` is the vault source the file becomes, assigned when the batch is created; uploading the same file to the vault again reports the same source. Read it with `GET /v1/vaults/:vault_id/raw/sources/:source_id` once the file is `"completed"`. It is `null` only for files recorded before source tracking. |
| `targets` | array | Upload targets, one per file: either `{"hash": ..., "transport": "api"}` (upload through the raw API route) or `{"hash": ..., "transport": "presigned", "url": "..."}` (upload to the given URL directly). |

Errors: `400 BadRequest`, `403 Forbidden`, `409 Conflict`, `422 Validation`.

#### GET /v1/vaults/:vault_id/file-ingests/:batch_id

Auth: required.

Reads a file ingest batch by id. The batch may belong to any vault the user
can access.

Path parameters: `batch_id` (`Uuid`).

Response: `200` with a `FileIngestBatch` (shape above).

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/file-ingests/:batch_id/resume

Auth: required.

Resumes an expired or interrupted batch so its pending files can be
uploaded again.

Path parameters: `batch_id` (`Uuid`).

No request body.

Response: `200` with the refreshed `FileIngestBatch`.

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/file-ingests/:batch_id/files/:hash/complete

Auth: required.

Acknowledges that a file with the given hash has been uploaded. This is
required after uploading via a presigned target (`transport: "presigned"`)
so the server records the upload as complete. Files uploaded through the raw
API route are acknowledged by the upload itself.

Path parameters: `batch_id` (`Uuid`), `hash` (`FileFingerprint`).

No request body.

Response: `204 No Content`.

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### POST /v1/vaults/:vault_id/file-ingests/:batch_id/commit

Auth: required.

Commits a fully uploaded batch and starts processing. The batch becomes a
pipeline job; poll or stream it through the jobs endpoints.

Path parameters: `batch_id` (`Uuid`).

No request body.

Response: `200` with a `JobResponse` (shape documented under
[Jobs](#jobs)).

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### Raw file upload route

##### POST /v1/vaults/:vault_id/file-ingests/:batch_id/files/:hash

Auth: required.

Uploads the raw bytes of one file in a batch. This route is served directly
by the HTTP layer and accepts `multipart/form-data` rather than JSON. Use it
only for files whose target in the batch has `transport: "api"`; files with a
`presigned` target are uploaded to their `url` and then acknowledged with the
`/complete` route. Only the user who created the batch may upload into it.
Uploading a file that is already marked `uploaded` succeeds without effect.

Path parameters:

| Parameter | Type | Description |
| --- | --- | --- |
| `batch_id` | `Uuid` | The batch to upload into. |
| `hash` | `FileFingerprint` | The file's SHA-256 hex digest; must match the manifest entry. |

Headers: `Authorization: Bearer <token>`.

Body: `multipart/form-data` with exactly one file part:

| Part | Value |
| --- | --- |
| `file` | The file content. The part must have a filename. |

Batch ownership, manifest membership and the storage transport are checked
before any of the body is read, and the body is read only up to the manifest
entry's declared `size`. The uploaded bytes are verified against the manifest:
the length must equal the declared `size` and the content hash must match the
`hash` path parameter, otherwise the upload is rejected. The staged object is
stored with the manifest entry's `mimetype`.

Response: `204 No Content` on success.

Errors:

| Status | Tag | Detail examples |
| --- | --- | --- |
| `400` | `BadRequest` | `"Invalid multipart upload"`, `"Uploaded file must have a filename"`, `"Uploaded file does not match its manifest"`, `"File ingest is <status>"` (batch is no longer uploading), `"Server-mediated upload is unavailable for this storage backend"` (the batch's target for this file is `presigned`, not `api`) |
| `401` | `Unauthorized` | `"Missing bearer token"`, `"Invalid credentials"` |
| `403` | `Forbidden` | Caller is not the vault owner who created the batch. |
| `404` | `NotFound` | `"File ingest not found"`, `"File is not in this ingest manifest"` |
| `422` | `Validation` | `"Invalid path parameter"` (batch id is not a UUID or hash is not a 64-character hex digest). |

Example using curl:

```
curl -sS -X POST "$BASE/v1/vaults/$VAULT/file-ingests/$BATCH/files/$HASH" \
  -H "Authorization: Bearer $API_KEY" \
  -F "file=@capital.md;type=text/markdown"
```

### Jobs

A job is a pipeline run that processes content for a vault (ingesting a URL,
processing a committed file batch, or compiling the wiki). Jobs are
long-running; clients poll the job object or subscribe to the job stream. All
jobs endpoints require authentication.

#### POST /v1/vaults/:vault_id/jobs/url

Auth: required.

Starts a job that fetches a URL and ingests it into the vault. The client
supplies a job id for idempotency.

Path parameters: `vault_id` (`Uuid`).

Request body (`URLSource`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `job_id` | `Uuid` | yes | Client-chosen job id. |
| `url` | string | yes | The URL to fetch and ingest. Canonicalized by the server. |
| `origin` | string | no | Origin annotation. |

Response: `201 Created` with a `JobResponse`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Job id. |
| `vault_id` | `Uuid` | Vault id. |
| `trigger` | `"staged_files"` \| `"url"` \| `"manual"` | How the job was started. |
| `source_id` | `Uuid` or `null` | For `"url"` jobs, the vault source the URL becomes, assigned when the job is accepted; every import of the same canonical URL into the vault reports the same source. `null` for other jobs: a file ingest reports a `source_id` per file on its batch. |
| `status` | `"pending"` \| `"running"` \| `"completed"` \| `"failed"` \| `"cancelled"` | Job lifecycle status. |
| `current_phase` | string | Name of the current pipeline phase. |
| `stages` | array | Pipeline stages, each `phase` (string) and `steps`: per-step progress entries `key`, `label`, `status` (`"pending"` \| `"running"` \| `"completed"` \| `"failed"`), `done` (number or `null`), `total` (number or `null`), `detail` (string). |
| `warnings` | array | Warnings, each `phase`, `message`, `count` (number) and `items` (array of strings). |
| `error` | string or `null` | Error detail when failed. |
| `created_at` | ISO 8601 | Creation time. |
| `updated_at` | ISO 8601 | Last update time. |
| `completed_at` | ISO 8601 or `null` | Completion time. |

Errors: `400 BadRequest`, `403 Forbidden`, `422 Validation`.

#### POST /v1/vaults/:vault_id/jobs/:job_id/retry

Auth: required.

Retries a failed URL job. Supply a new job id in the body; the new job
re-runs the original URL.

Path parameters: `vault_id` (`Uuid`), `job_id` (`Uuid`) - the failed job.

Request body (`CompileRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `job_id` | `Uuid` | yes | The new job id for the retry. |

Response: `201 Created` with a `JobResponse` for the new job.

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### GET /v1/vaults/:vault_id/jobs

Auth: required.

Lists jobs for a vault, newest first, optionally filtered by status.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `limit` | integer | no | Page size (see [Pagination](#pagination)). |
| `offset` | integer | no | Page offset. |
| `status` | `"active"` \| `"pending"` \| `"running"` \| `"completed"` \| `"failed"` \| `"cancelled"` | no | Filter by status. `"active"` selects pending and running jobs. |

Response: `200` with a `JobPage` (standard page envelope of `JobResponse`
objects).

Errors: `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/jobs/:job_id

Auth: required.

Reads a single job.

Path parameters: `vault_id` (`Uuid`), `job_id` (`Uuid`).

Response: `200` with a `JobResponse`.

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### GET /v1/vaults/:vault_id/jobs/:job_id/stream

Auth: required.

Streams job progress as server-sent events. The stream stays open until the
job reaches a terminal status.

Path parameters: `vault_id` (`Uuid`), `job_id` (`Uuid`).

Response: `200` with content type `text/event-stream`. The server also sets
`Cache-Control: no-cache`, `Connection: keep-alive`, and
`X-Accel-Buffering: no` on stream responses.

Events:

| Event | `data` | Description |
| --- | --- | --- |
| `connected` | `{"id": "<job_id>"}` | Sent once when the stream opens. |
| `message` | JSON `JobProgressSnapshot` | Unnamed SSE event, sent whenever the job's progress changes. |
| `heartbeat` | `{}` | Keepalive after about 30 seconds without a frame; ignore. |
| `done` | `{"id": "<job_id>"}` | Sent once when the job reaches `completed`, `failed` or `cancelled`; the stream then closes. |

The `message` payload is a `JobProgressSnapshot`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `Uuid` | Job id. |
| `vault_id` | `Uuid` | Vault id. |
| `trigger` | `"staged_files"` \| `"url"` \| `"manual"` | Job trigger. |
| `job_status` | `"pending"` \| `"running"` \| `"completed"` \| `"failed"` \| `"cancelled"` | Job status. |
| `phase` | string | Current phase name. |
| `steps` | array | `PipelineProgressStep` entries (same shape as `progress_steps` in `JobResponse`). |
| `error` | string | Present only when the job failed. |
| `updated_at` | ISO 8601 or `null` | Last update time. |
| `completed_at` | ISO 8601 or `null` | Completion time. |

Raw wire format:

```
event: connected
data: {"id":"3fa85f64-5717-4562-b3fc-2c963f66afa6"}

data: {"id":"3fa85f64-...","vault_id":"...","trigger":"url","job_status":"running","phase":"fetch","steps":[...],"updated_at":"...","completed_at":null}

event: done
data: {"id":"3fa85f64-5717-4562-b3fc-2c963f66afa6"}
```

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

### Compile

Compile endpoints drive the pipeline that assembles a vault's wiki from its
sources. Both endpoints require authentication and vault ownership (the
`owner` role).

#### POST /v1/vaults/:vault_id/compile

Auth: required (vault owner).

Requests a compile of the vault's wiki. The client supplies a job id for the
compile run. If a compile is already waiting to run for the vault, the request
joins it: the response describes that existing run, whose `id` can differ from
the submitted `job_id`.

Path parameters: `vault_id` (`Uuid`).

Request body (`CompileRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `job_id` | `Uuid` | yes | Client-chosen id for the compile run. |

Response: `202 Accepted` with a `JobResponse` whose `trigger` is `"manual"`.
Track progress through the jobs endpoints, or stream it with
`GET /v1/vaults/:vault_id/jobs/:job_id/stream`.

Errors: `403 Forbidden`, `503 ServiceUnavailable`, `422 Validation`.

#### POST /v1/vaults/:vault_id/compile/:run_id/cancel

Auth: required (vault owner).

Cancels a compile run.

Path parameters: `vault_id` (`Uuid`), `run_id` (`Uuid`).

No request body.

Response: `204 No Content`.

Errors: `403 Forbidden`, `422 Validation`.

### Attention

#### GET /v1/vaults/:vault_id/attention

Auth: required.

Returns what in the vault needs attention. The first two fields are fixed by
the next Update; the rest need an admin.

Path parameters: `vault_id` (`Uuid`).

Response: `200` with an `AttentionReport`:

| Field | Type | Description |
| --- | --- | --- |
| `unwritten_articles` | array of string | Titles of topics whose article has not been written. |
| `new_sources` | number | Sources added since the last completed Update. |
| `unread_sources` | array | `{id, title}` of sources the last completed Update had but could not read. |
| `left_out_files` | array of string | Source files the last completed Update could not register. |
| `unsearchable_sources` | array of string | Paths of sources set aside from the search index. |
| `unplaced_links` | array | `{source_slug, source_title, target_slug, target_title}` entries: links chosen for an article but absent from its text. |

Errors: `403 Forbidden`, `422 Validation`.

### Costs

All costs endpoints require authentication. Recorded AI costs are not a bill. Provider reports and token-based estimates can be incomplete. An Update is attributed to the vault owner, not necessarily its initiator.

#### GET /v1/costs/usage

Requires an account credential, `scope=personal` or `scope=admin`, and `month=YYYY-MM` in UTC. Personal reports always use the authenticated user. Admin reports require a current server administrator (otherwise `403`) and include costs without a current account.

Returns `days`, `previous_days`, `previous_micros`, `entries` and `people`. Amounts are integer millionths of a US dollar. Completed months compare to the whole prior month; the current month compares the same calendar days through today, capped by the previous month’s length. Each entry has `day`, `activity`, `micros`, `vault`, `run` and `phase`. Vault names and Update run IDs are withheld without current membership. Updates crossing a date boundary show only costs recorded in the selected window. The separate `people` breakdown (admin only, otherwise empty) groups daily activity by current account email, or null when unavailable. Admin reports also include `models` (day, activity, model and micros); a null model includes older Ask totals that may combine several models. Personal reports include `conversations` (day, activity, session_id, title and micros) for linked Ask costs in currently accessible conversations only. The opposite scope gets an empty array in each case. Ask includes reply generation (`query.stream`), title generation (`query.title`) and searches made for a reply (`query.search`). Standalone and older unclassified search costs appear as `query.embed`. Older title costs count toward Ask without a conversation link. Breakdowns describe the same costs; do not sum them together.

New Ask settlements write one `query.stream` cost event per priced model for the reply, including fact extraction when applicable. Counts are cost records, not replies. Deleting a reply clears the link without dropping the cost. There is no inferred historical mapping.

#### GET /v1/costs

Auth: required.

Returns cost aggregates across all of the user's vaults.

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `since` | date string | no | Restrict to events on or after this date. |
| `until` | date string | no | Restrict to events before this date. |

Response: `200` with a `CostAggregate`:

```json
{
  "total_usd": "12.34",
  "event_count": 1287,
  "by_vault": [
    { "key": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "total_usd": "8.10", "event_count": 900 }
  ],
  "by_event_type": [
    { "key": "generation", "total_usd": "11.00", "event_count": 1000 }
  ]
}
```

| Field | Type | Description |
| --- | --- | --- |
| `total_usd` | string | Total cost in US dollars (string to preserve precision). |
| `event_count` | number | Total number of costed events. |
| `by_vault` | array | `CostBreakdown` entries (`key`, `total_usd`, `event_count`) per vault. |
| `by_event_type` | array | `CostBreakdown` entries per event type. |

Errors: `422 Validation`.

#### GET /v1/vaults/:vault_id/costs

Auth: required.

Returns cost aggregates for a single vault.

Path parameters: `vault_id` (`Uuid`).

Query parameters: `since`, `until` (as above).

Response: `200` with a `CostAggregate`.

Errors: `403 Forbidden`, `422 Validation`.

### Documents

Document endpoints read content by path: articles (wiki or source), chunk
ranges, and link graphs. All documents endpoints require authentication.

#### GET /v1/vaults/:vault_id/doc

Auth: required.

Resolves a document path to its article metadata and body. This is the
general-purpose document reader; it serves both wiki articles and source
documents.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | yes | The document path to resolve. |

Response: `200` with a `DocResponse` (shape documented under
[Sources](#get-v1vaultsvault_idrawsourcessource_id)). The `article` union
also includes wiki articles:

| Field | Type | Description |
| --- | --- | --- |
| `kind` | `"wiki"` | Discriminator for wiki articles. |
| `id` | `Uuid` | Article id. |
| `vault_id` | `Uuid` | Vault id. |
| `topic_id` | `Uuid` | Topic id the article belongs to. |
| `file_path` | string | Article path. |
| `body_hash` | string | Hash of the article body. |
| `title` | string | Article title. |
| `precis` | string | Summary. |
| `tags` | array of string | Assigned tags. |
| `created_at` | ISO 8601 or `null` | Creation time. |
| `updated_at` | ISO 8601 or `null` | Last update time. |
| `slug` | string | Stable slug. |

Errors: `400 BadRequest`, `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### GET /v1/vaults/:vault_id/search

Auth: required; read access to the vault and permission to use server models.

Query parameters: `q` (required, 1–2000 characters) and optional `path` to restrict retrieval to one document. Returns an array of `SearchHit` objects: `path`, `chunk_index`, `heading`, `text`, and `score`. This retrieves passages rather than generating a prose answer and may invoke the embedding model.

Available as `gm search <query> [--path <document>]` and MCP `search_vault` (whose query parameter is named `query` and whose result wraps the array in `hits`).

#### GET /v1/vaults/:vault_id/chunks

Auth: required.

Reads the chunk range of a document. Documents are split into numbered
chunks; this endpoint returns a contiguous slice.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | yes | Document path. |
| `start` | integer (string form) | yes | First chunk index (inclusive). |
| `end` | integer (string form) | yes | Last chunk index (inclusive). |

Response: `200` with an array of `Chunk`:

| Field | Type | Description |
| --- | --- | --- |
| `path` | string | Document path. |
| `chunk_index` | number | Chunk position. |
| `heading` | string | Chunk heading. |
| `body` | string | Chunk text. |
| `content_hash` | string | Hash of the chunk content. |

Errors: `403 Forbidden`, `422 Validation`.

#### GET /v1/vaults/:vault_id/links

Auth: required.

Reads the link graph around a document.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `path` | string | yes | Document path. |

Response: `200` with a `LinkedArticles`:

| Field | Type | Description |
| --- | --- | --- |
| `outgoing` | array of `WikiArticleOverview` | Articles this document links to. |
| `incoming` | array of `WikiArticleOverview` | Articles linking to this document. |
| `related` | array of `WikiArticleOverview` | Related articles. |

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

### Sessions

Sessions record a conversation's history for a vault: exchanges (a question
and its answer) and BTWs (commentary anchored to a quote from a source
document, with its own follow-up exchanges).

The sessions group is read-oriented. Over HTTP you can:

- promote an exchange to a source document,
- list sessions,
- list sessions by origin document,
- read a session's events,
- read a session's markdown export.

Conversation content is written through reply create/retry and settlement, not a direct transcript-edit endpoint. New conversations use `session.kind: "new"`; follow-ups use `session.kind: "existing"` (see [Creating replies](#post-v1vaultsvault_idreplies)). Continue changes application placement/default without rewriting content. All session endpoints require authentication and owner-scoped access.

#### POST /v1/vaults/:vault_id/sessions/:session_id/exchanges/:exchange_id/promote

Auth: required (vault `editor` or `owner`).

Promotes a session exchange into the vault's content. Owners promote the
exchange into an ingested source document directly; editors without owner
role create a proposal instead. The caller must own the conversation. Only selected completed/stopped answers with nonempty text are eligible; failed partials and live answers are not promoted. Existing source/proposal replay preserves its stable identity.

Path parameters:

| Parameter | Type | Description |
| --- | --- | --- |
| `vault_id` | `Uuid` | Vault id. |
| `session_id` | `SessionId` | Session id. |
| `exchange_id` | `Uuid` | The exchange to promote. |

No request body.

Response: `201 Created` with a `PromoteExchangeResponse`:

| Field | Type | Description |
| --- | --- | --- |
| `mode` | `"ingested"` \| `"proposed"` | `"ingested"` when written as a source document; `"proposed"` when a proposal was created. |
| `path` | string | The resulting document or proposal path. |
| `title` | string or `null` | Title of the promoted content. |
| `document_id` | `Uuid` or `null` | Source document id when `mode` is `"ingested"`. |
| `proposal_id` | `Uuid` or `null` | Proposal id when `mode` is `"proposed"`. |

Errors: `400 BadRequest` (not completed/stopped, or no nonempty answer), `403 Forbidden`,
`404 NotFound`, `503 ServiceUnavailable`, `422 Validation`.

#### GET /v1/me/conversations

Auth: required.

Lists every conversation the caller owns, standalone and anchored alike, most recently updated first. Use it to find a conversation without first selecting its vault; open it at `GET /v1/vaults/:vault_id/sessions/:session_id` with the returned `vault_id`.

Query parameters: `limit`, `offset` (see [Pagination](#pagination)); optional `search` (at most 200 characters), a case-insensitive substring matched against the conversation title, opening question and anchored passage's quote. `pagination.total` counts the matches.

Response: `200` with a standard page envelope. Each item is a `SessionOverview` plus `vault_id` (`Uuid`) and `vault_name` (string or `null`): the vault the conversation searched.

A conversation stays listed after the caller loses membership of its vault, with the vault's current name and the origin document's current title. A key limited to some vaults lists only those vaults' conversations. Listing grants no access to vault documents, search or follow-ups.

Errors: `422 Validation`.

#### DELETE /v1/me/conversations/:session_id

Auth: required.

Deletes a conversation the caller owns, together with every conversation anchored on its answers, their history, and any share links to them. Current membership of the conversation's vault is not required.

Path parameters: `session_id` (`SessionId`).

Response: `204`.

Errors: `403 Forbidden` (the key cannot make changes, or is limited to other vaults), `404 NotFound` (no such conversation owned by the caller), `409 Conflict` (a reply is in progress; stop it first), `422 Validation`.

#### GET /v1/vaults/:vault_id/sessions

Auth: required.

Lists the caller's conversations in this vault, standalone and anchored (BTWs) alike, most recently updated first. Each item carries its `origin`, so clients can show what an anchored conversation is about.

The native conversation contract below is implemented in this checkout, not yet deployed through a production data cutover. See [conversation authority and cutover boundaries](docs/conversations.md).

Path parameters: `vault_id` (`Uuid`).

Query parameters: `limit`, `offset` (see [Pagination](#pagination)).

Response: `200` with a `SessionPage` (standard page envelope). Each item is a
`SessionOverview`:

| Field | Type | Description |
| --- | --- | --- |
| `id` | `SessionId` | Session id. |
| `title` | string or `null` | Private display title. Fall back to the opening question when absent. |
| `query` | string | The first exchange's question. |
| `created_at` | ISO 8601 | Creation time. |
| `updated_at` | ISO 8601 | Last update time. |
| `user_id` | `Uuid` | Owner of the session. |
| `origin` | `SessionOrigin` or `null` | The document the session originated from, if any. |
| `origin_title` | string or `null` | Current document title or parent conversation title (otherwise its opening question), resolved at read time. `null` when unresolved. |

`SessionOrigin` is a tagged union. A document origin has `kind: "document"`, `doc_path`, `origin_scope` (`"vault"` or `"personal"`) and `passage`, which is `null` for a conversation about the whole document. An answer origin has `kind: "answer"`, parent `session_id`, parent `exchange_id` and `passage`. A `Passage` is `{quote, context, section, occurrence}`: `quote` is the selected text, `context` is the paragraph it was selected in (empty when not recorded), `section` is the passage's section index or `null`, and `occurrence` says which match of the quote is meant, counted from 1.

Errors: `403 Forbidden`, `422 Validation`.

#### PATCH /v1/vaults/:vault_id/sessions/:session_id

Rename a conversation you own in a vault you belong to. Requires `change`. Body: `{ "title": "The Paris Commune" }`. The trimmed title must be a single line of 1–120 characters. Returns `200` with `{ "title": "The Paris Commune" }`.

#### POST /v1/vaults/:vault_id/sessions/:session_id/title

Generate a private title for an untitled conversation you own in a vault you belong to. Requires `ask` and model access. No body. Returns `200` with `{ "title": "…" }`. An existing title wins even if saved during generation. The web app requests this separately after creating a conversation (including a BTW). Existing conversations can request one explicitly; opening the Workbook or reading a conversation never triggers a model call.

The model sees the question and, where available, the source title and selected words. Each field is limited to the first and last 2,000 characters, keeping both the setup and the final request without sending full sources or a transcript. Output is capped at four tokens per allowed title character to accommodate byte-level tokenization. An incomplete or invalid result leaves the conversation untitled (`503`). Both title operations leave the history, sharing, and last activity timestamp unchanged.

#### GET /v1/vaults/:vault_id/sessions/by-origin

Auth: required.

Lists the caller's conversations that originated from a given document.

Path parameters: `vault_id` (`Uuid`).

Query parameters:

| Parameter | Type | Required | Description |
| --- | --- | --- | --- |
| `doc_path` | string | yes | The origin document path. |

Response: `200` with an array of `SessionDetail`, discriminated by `availability`:

| Variant | Fields | Description |
| --- | --- | --- |
| `"available"` | `session: SessionOverview`, `exchanges: SessionExchange[]`, `activity: SessionActivity \| null` | Authorized recorded content plus the current operation observation. |
| `"unavailable"` | `session: SessionOverview`, `detail: string` | The owned note remains identifiable, but its content could not be read consistently. There is no fabricated empty `exchanges` array. |

Access is rechecked before returning the captured conversations. Missing or corrupt authorized note content yields the unavailable variant; loss of ownership or membership fails the request instead of disclosing that note.

Errors: `403 Forbidden`, `404 NotFound`, `503 ServiceUnavailable`, `422 Validation`.

#### GET /v1/vaults/:vault_id/sessions/:session_id

Auth: required.

Reads an owned session's native history projection. It returns the session's overview and the selected attempt for each exchange, plus owned direct answer-origin threads. Retained provider messages and generation internals are not exposed.

The owner can read a conversation after losing membership of its vault: the saved exchanges are returned as written. Asking a follow-up, exporting through a share link, and reading the vault's documents still require current membership. A key limited to other vaults is refused with `403`.

Path parameters: `vault_id` (`Uuid`), `session_id` (`SessionId`).

Response: `200` with a `SessionResponse`:

A `SessionResponse` is the available `SessionDetail` variant plus `threads`:

| Field | Type | Description |
| --- | --- | --- |
| `availability` | `"available"` | A root that cannot be read fails the request with `503` instead. |
| `session` | `SessionOverview` | Id, opening question, origin, origin title and timestamps. |
| `exchanges` | array of `SessionExchange` | Selected exchanges in acceptance order, including same-attempt committed progress. |
| `activity` | `SessionActivity` or `null` | Live operation readiness; null when no operation remains pending. |
| `threads` | array of `SessionDetail` | Owned direct answer-origin conversations. |

`SessionActivity` contains `reply_id: Uuid` and `status: "admitting" | "running" | "settling"`. A recorded terminal answer can coexist with `activity.status: "settling"` while the operation projection catches up. Follow-up remains blocked until activity clears; do not infer readiness from answer length or terminal content alone.

The reader checks the current receipt around each history read, then rechecks ownership and membership for the returned root/child IDs. Root corruption, missing operations behind pending history, or an acknowledged tail absent from the captured file produce `503`, not invented content or read-triggered repair. This is a bounded multi-part read, not a global atomic snapshot or a guarantee that no child was added after enumeration. An initial admission without acknowledged readable history remains unavailable until admission completes.

`SessionExchange` is a question and its answer:

| Field | Type | Description |
| --- | --- | --- |
| `exchange_id` | `Uuid` | Exchange id. |
| `reply_id` | `Uuid` | Required selected attempt identity. |
| `status` | `"running"` \| `"completed"` \| `"stopped"` \| `"failed"` | Explicit state; an empty answer does not imply running. |
| `error` | string or `null` | Recorded failure detail, otherwise null. |
| `query` | string | The question. |
| `sources` | array of `ThinkingSource` | What the agent searched and read for this answer. |
| `answer` | string | Recorded answer, including a labelled private failed partial, or the same live attempt's committed partial. |
| `citations` | array of `Citation` | Numbered citations found in the answer. |
| `version` | number or `null` | DB observation version for the active attempt; null for history-only content. Compare only within the same `reply_id`. |
| `ts` | ISO 8601 or `null` | Recorded timestamp; unknown historical time remains null. |

A Markdown link such as `[Work title](raw/work.md#^p3 "citation")` uses the link title `citation` to mark an automatically inserted source label. A reader can show its citation number instead of the label. Preserve unmarked link text: it can be part of the sentence. Multiple passages of a work may follow its link as individual section links.

BTWs are separate conversations in `threads`.

`ThinkingSource`:

| Field | Type | Description |
| --- | --- | --- |
| `label` | string | Display label. |
| `type` | `"article"` \| `"raw"` \| `"search"` \| `"query"` \| `"links"` | Source kind. |
| `document_id` | `Uuid` or `null` | Referenced document, when applicable. |
| `title` | string or `null` | Title. |
| `scope` | `"kb"` \| `"web"` or `null` | Search scope. |
| `path` | string or `null` | Document path. |
| `thinking` | string or `null` | Notes about the source. |
| `ranges` | array | `{start, end}` chunk ranges (optional). |
| `full` | boolean | Whether the full document was used (optional). |

Errors: `403 Forbidden`, `404 NotFound`, `503 ServiceUnavailable` (unavailable or inconsistent history), `422 Validation`.

#### POST /v1/vaults/:vault_id/sessions/:session_id/export

Auth: required; caller must own the conversation and remain a vault member.

Exports the caller's saved root conversation and all directly attached saved BTW threads as one file, rendered from canonical history rather than `.md` sidecars. Includes recorded passage context and prose citations, not drafts, research traces or generation internals. Root and direct-child reads are separate authorized observations, not an atomic database/object-store snapshot. Does not create a share, publish content or store an artifact.

Path parameters: `vault_id` (`Uuid`), `session_id` (`SessionId`).

Request body (`SessionExportRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `format` | `"pdf"` \| `"markdown"` | yes | The file to return. |
| `paper` | `"a4"` \| `"us-letter"` | no | PDF paper size; defaults to `a4`. Ignored for Markdown. |
| `messages` | nonempty array of `{ session_id, exchange_id, role }` | no | Independent message selection, where `role` is `"user"` or `"assistant"`; omitted means everything. Applies identically to PDF and Markdown. |

Each `messages` entry selects one message from the root conversation or a directly attached note. Output follows saved conversation order, not request order, and duplicates are included once. A section's originating passage is included when that section's first question is included. Unknown message identities return `409 Conflict`; an empty selection returns `422 Validation`.

Response: `200` with the file as the body.

| Header | Value |
| --- | --- |
| `Content-Type` | `text/markdown` or `application/pdf`. |
| `Content-Disposition` | `attachment; filename="<name>.md"` or `.pdf`. The name is a slug of the first included root question if the first included exchange contains it, otherwise `conversation`. Excluded questions are never used. Exposed to browsers through `Access-Control-Expose-Headers`. |

Uses `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff`. Markdown does not invoke the PDF renderer. Cancellation interrupts PDF rendering. One PDF is rendered at a time; a concurrent request returns `503 ServiceUnavailable`.

Private source links require access to the original vault. Images are linked descriptions in PDF, not fetched assets. See [publication setup and limitations](docs/conversations.md#publication) and [CLI/MCP equivalents](docs/conversations.md#api-cli-and-mcp).

Errors: `403 Forbidden`, `404 NotFound`, `409 Conflict` (included content still generating/saving), `503 ServiceUnavailable` (required history unavailable, renderer busy, or PDF preparation failed), `422 Validation`. Ordinary authentication failures remain `401 Unauthorized`.

### Replies

Replies are the unit of work for querying a vault's knowledge base. There is
no non-streaming query endpoint: to ask a question you create a reply, then
consume its event stream until it finishes.

All replies endpoints require authentication.

#### POST /v1/vaults/:vault_id/replies

Auth: required.

Creates a reply in a new or existing session. The server reserves the exact request and confirms its native history admission before returning `202`; generation then runs in the background. Results are delivered over the reply's event stream. Conversation history and highlighted
passage context come from the saved session and its reply branches.

Path parameters: `vault_id` (`Uuid`).

Request fields:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `reply_id` | `Uuid` | yes | Client-chosen id for the reply. Used for idempotency: submitting the same `reply_id` with an identical request returns the existing reply (with its `session_id`) instead of creating a new one, including an already accepted later attempt. Submitting the same `reply_id` with a different request returns `409 Conflict`. A new ID cannot create another attempt in an existing exchange; use explicit retry. |
| `exchange_id` | `Uuid` | yes | Client-chosen id for the question within the conversation. A retry retains this id and uses a new `reply_id`. |
| `session` | object | yes | New-session details or an existing session destination, described below. |
| `question` | string | yes | The question to answer. |
| `origin_path` | string | no | Path of the document the question is about. |
| `origin_scope` | `"vault"` \| `"personal"` | no | Whether the origin document is vault content or the user's personal documents. Defaults to `"vault"`. |
| `inline` | boolean | no | Whether the question was asked inline beside its passage. `true` answers as a BTW with a brief-answer cue; `false` or omitted gives a full answer. |

**New session — `session.kind: "new"`**:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `kind` | `"new"` | yes | Create or reuse a session by idempotency key. |
| `idempotency_key` | string | yes | An owned session with the same creation key is reused; another user cannot take it over. |
| `origin` | `SessionOrigin` | no | Origin document and optional highlighted passage, saved with the session. |

**Existing session — `session.kind: "existing"`**:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `kind` | `"existing"` | yes | Append to a saved session. |
| `id` | `SessionId` | yes | Destination session. |

Answer style is frozen at acceptance from `inline`: `true` answers as a BTW with a brief-answer cue, and `false` or absent gives a full answer. It is not supplied as client `mode`. A retry keeps the original request's `inline`. A new BTW is a session whose origin has a selected passage. Follow-ups target that BTW's own session ID.

Response: `202 Accepted` with a `CreateReplyResponse`:

| Field | Type | Description |
| --- | --- | --- |
| `reply_id` | `Uuid` | The reply id (echoes the submitted `reply_id`). |
| `session_id` | `SessionId` | The session the reply belongs to. |

Example (new session):

```json
{
  "reply_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "exchange_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "question": "What does this document argue?",
  "session": {
    "kind": "new",
    "idempotency_key": "session-for-capital",
    "origin": {
      "kind": "document",
      "doc_path": "raw/books/capital.md",
      "origin_scope": "vault",
      "passage": null
    }
  }
}
```

Example (append to a session):

```json
{
  "reply_id": "1f0fad5b-d9cb-469f-a165-70867728950e",
  "exchange_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  "session": { "kind": "existing", "id": "session_42" },
  "question": "And the falling rate of profit?"
}
```

Errors: `400 BadRequest`, `409 Conflict` (incompatible identity reuse, a live reply already occupies the conversation, or history needs reconciliation), `403 Forbidden`, `404 NotFound`, `503 ServiceUnavailable`, `422 Validation`.

After an ambiguous acceptance/storage failure, retry the same reply ID and command rather than creating a replacement. No model/tool call may precede confirmed admission.

#### POST /v1/vaults/:vault_id/replies/:reply_id/retry

Auth: required.

Retries a failed reply. Only replies in the `failed` status can be retried,
and the retry must use a new `reply_id`. The retry keeps the original question,
options, exchange ID, session, and parent reply. Highlighted passage context
comes from the saved conversation, even when the failed reply created it. The new attempt keeps the failed request's `inline` choice.

Path parameters: `vault_id` (`Uuid`), `reply_id` (`Uuid`) - the failed reply.

Request body (`RetryReplyRequest`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `reply_id` | `Uuid` | yes | The new reply id for the retry. Must differ from the failed reply's id. |

Response: `202 Accepted` with a `CreateReplyResponse` for the new reply.

If that response is lost, resend the same failed reply ID in the path and the same new reply ID in the body. Exact redelivery returns the accepted replacement even if it has already completed or failed; it does not start another generation. Session and BTW clients retain this pair until acknowledgment. The retry endpoint also verifies the predecessor ID; matching the replacement payload does not authorize redelivery through a different predecessor. A new ID is required only for a new generation retry, not for redelivery of its acceptance.

Errors: `400 BadRequest` (reply is not failed, or retry id equals the
original), `409 Conflict`, `403 Forbidden`, `404 NotFound`,
`503 ServiceUnavailable`, `422 Validation`.

#### POST /v1/vaults/:vault_id/replies/:reply_id/stop

Auth: required; caller must own the reply and remain a vault member.

Records stop intent while the reply is admitting or running. A stop committed before result freeze wins; a later stop does not replace a frozen or completed result. No request body. Repeated calls are safe.

Response: `204 No Content`. Observe the stream for confirmed stopped/terminal state.

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### GET /v1/vaults/:vault_id/replies/:reply_id/stream

Auth: required.

Streams the caller's private reply as server-sent events. Another vault member cannot read it. Membership is rechecked before events are emitted. The stream remains open until terminal `completed`, `stopped`, or `failed` state, or ends when access is revoked.

Path parameters: `vault_id` (`Uuid`), `reply_id` (`Uuid`).

Response: `200` with content type `text/event-stream`. As with job streams,
the server sets `Cache-Control: no-cache`, `Connection: keep-alive`, and
`X-Accel-Buffering: no`.

Events:

| Event | `data` | Description |
| --- | --- | --- |
| `connected` | `{"id": "<reply_id>"}` | Sent once when the stream opens. |
| `message` | JSON `ReplySnapshot` | Unnamed SSE event, sent whenever the reply's state changes. |
| `heartbeat` | `{}` | Keepalive after about 30 seconds without a frame; ignore. |
| `done` | `{"id": "<reply_id>"}` | Sent once after `completed`, `stopped`, or `failed`; the stream then closes. |

The `message` payload is a `ReplySnapshot`:

| Field | Type | Description |
| --- | --- | --- |
| `reply_id` | `Uuid` | Reply id. |
| `session_id` | `SessionId` | Session the reply belongs to. |
| `status` | `"admitting"` \| `"running"` \| `"settling"` \| `"completed"` \| `"stopped"` \| `"failed"` | Operation status. Admitting and settling are nonterminal; settling does not permit another generation or a late stop. |
| `answer` | string | The answer text (may be partial while running). |
| `sources` | array | `ReplySource` entries: the `ThinkingSource` fields plus an optional `pending` boolean. |
| `error` | string or `null` | Error detail when failed. |
| `version` | number | Monotonic revision within this reply ID; not comparable across retries. |
| `created_at` | ISO 8601 | Creation time. |
| `updated_at` | ISO 8601 | Last update time. |

Example message:

```json
{
  "reply_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "session_id": "session_42",
  "status": "completed",
  "answer": "The labor theory of value holds that...",
  "sources": [
    {
      "type": "article",
      "document_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
      "path": "wiki/value.md",
      "title": "Value",
      "label": "wiki/value.md",
      "scope": null,
      "thinking": null,
      "full": true,
      "ranges": [{ "start": 0, "end": 3 }]
    }
  ],
  "error": null,
  "version": 4,
  "created_at": "2025-06-01T12:34:56.789Z",
  "updated_at": "2025-06-01T12:34:58.789Z"
}
```

The stream observes the DB operation projection, not the conversation history. Native writers project terminal state only after canonical history publication. If a private session response already supplied recorded terminal content, retain that content over a lagging stream projection and show finalizing until terminal operation confirmation. Ignore nonincreasing versions within the same reply ID and observations for a different selected reply. A connection ending without terminal confirmation is a connection failure: reconnect the same reply, not the generation retry endpoint.

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

### Shares

Shares make a session or reference readable by anyone with the share link,
without authentication. All share-management endpoints require
authentication.

#### POST /v1/shares

Auth: required (session credential).

Returns the active share for a session or reference, creating it if there is
none. A subject has at most one active share per user, so repeating the request
returns the same `token`; a different `include_annotations` updates that share
in place. Share creation requires a browser session; API keys cannot
create shares (the server returns `403 Forbidden`).

Request body (`ShareCreate`):

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `subject_kind` | `"session"` \| `"reference"` | yes | What to share. |
| `subject_id` | `Uuid` | yes | Id of the session or reference to share. |
| `include_annotations` | boolean | no | Whether to include annotated passages in the shared view. Defaults to `true`. |

Response: `201 Created` with a `ShareOverview`:

```json
{
  "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
  "token": "f7c2ab90",
  "subject_kind": "session",
  "subject_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "created_by": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "include_annotations": true,
  "created_at": "2025-06-01T12:34:56.789Z",
  "revoked_at": null
}
```

`token` is used in the public URL. `revoked_at` is `null` for an active share.

Errors: `403 Forbidden`, `404 NotFound`, `422 Validation`.

#### GET /v1/shares

Auth: required.

Lists the authenticated user's shares, newest first, including revoked ones.

Query parameters (`SharesQuery`), both optional: `subject_kind` and
`subject_id` restrict the list to one subject.

Response: `200` with an array of `ShareOverview`.

Errors: `422 Validation`.

#### DELETE /v1/shares/:share_id

Auth: required.

Revokes a share. Revoked shares return `404` from the public endpoint.

Path parameters: `share_id` (`Uuid`).

Response: `204 No Content`.

Errors: `404 NotFound`, `422 Validation`.

### Public

#### GET /v1/public/shares/:token

Auth: none.

Resolves a share token to the shared content. This endpoint is unauthenticated
so shared links work for anyone. The response carries
`X-Robots-Tag: noindex` and `Referrer-Policy: no-referrer` headers.

Path parameters: `token` (string) - the share token.

Response: `200` with a `SharedShareDetail`, a union discriminated by
`subject_kind`:

**`subject_kind: "session"`**:

| Field | Type | Description |
| --- | --- | --- |
| `subject_kind` | `"session"` | Discriminator. |
| `title` | string | Session title. |
| `created_at` | ISO 8601 | Creation time. |
| `turns` | array | Completed and stopped turns in display order, including attached notes. Empty until there is a saved turn to show. |
| `notes_anchor` | string or `null` | Fragment for the attached notes section, if present. |
| `requires_vault` | boolean | Whether the prose contains links that still need vault access. |

Each turn has `query`, `answer` (Markdown), `status` (`completed` or `stopped`), and `sources` (the recorded research steps for that turn, possibly empty). A turn can include a published `excerpt` and `note: true` for attached notes. `anchor` and optional `heading_ids` preserve fragment links. Failed and in-progress replies are omitted.

Trace document keys are local to the turn, not vault paths; `document_id` is always null. A read may include `cited` passage indexes. The trace contains the recorded searches, document titles, read ranges, and notes shown in Workbook, but not retrieved text or access to sources. Existing share links resolve the current saved turns and traces without needing to be recreated.

**`subject_kind: "reference"`**:

| Field | Type | Description |
| --- | --- | --- |
| `subject_kind` | `"reference"` | Discriminator. |
| `title` | string or `null` | Reference title. |
| `markdown` | string | Rendered reference markdown. |
| `origin` | string or `null` | Origin annotation. |
| `author` | string or `null` | Author. |
| `published` | string or `null` | Publication date. |
| `annotations` | array | `SharedAnnotation` entries: `passage` (a `Passage`, as in `SessionOrigin`), `exchanges` (array of `{query, answer}`), `created_at`. |
| `created_at` | ISO 8601 | Creation time. |

Reference annotations use the same completed/stopped selection and retain only their query/answer surface. Private history richness does not widen bearer disclosure.

Errors: `404 NotFound` (unknown, expired, or revoked share),
`503 ServiceUnavailable`, `422 Validation`.

## Integration guide

For first-class commands, tools and their response conventions, see [Command line and MCP](docs/interfaces.md).

This section walks through a complete integration: authenticate with an API
key, list your vaults, create a reply, and consume its stream. It assumes a
base URL stored in `$BASE` (for example `https://api.example.com`) and the
full API key stored in `$API_KEY`.

### Authenticating

Create an API key once (from the web app or via the code flow), then send it
on every request:

```
Authorization: Bearer <api_key>
```

For interactive use from a terminal, `gm login` signs in through the OAuth
device flow and keeps its own tokens.

### Listing vaults

```
curl -sS "$BASE/v1/vaults" \
  -H "Authorization: Bearer $API_KEY"
```

Response:

```json
{
  "items": [
    {
      "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
      "name": "Research",
      "owner_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
      "created_at": "2025-06-01T12:34:56.789Z"
    }
  ],
  "pagination": { "limit": 50, "offset": 0, "total": 1 },
  "roles": { "3fa85f64-5717-4562-b3fc-2c963f66afa6": "owner" }
}
```

Take a vault id from `items[].id`; call it `$VAULT`.

### Creating a reply

```
curl -sS -X POST "$BASE/v1/vaults/$VAULT/replies" \
  -H "Authorization: Bearer $API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "reply_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "exchange_id": "0f8fad5b-d9cb-469f-a165-70867728950e",
    "session": { "kind": "new", "idempotency_key": "vault-summary" },
    "question": "Summarize the vault"
  }'
```

Response (`202 Accepted`):

```json
{ "reply_id": "3fa85f64-5717-4562-b3fc-2c963f66afa6", "session_id": "session_42" }
```

Generate a fresh UUID for `reply_id` on every new question; the server is
idempotent on it.

### Consuming the reply stream

The reply runs in the background. Subscribe to its stream to receive state
updates:

```
curl -N "$BASE/v1/vaults/$VAULT/replies/$REPLY_ID/stream" \
  -H "Authorization: Bearer $API_KEY"
```

Example output (including a keepalive):

```
event: connected
data: {"id":"3fa85f64-5717-4562-b3fc-2c963f66afa6"}

data: {"reply_id":"3fa85f64-5717-4562-b3fc-2c963f66afa6","session_id":"session_42","kind":"exchange","status":"running","answer":"","sources":[],"error":null,"version":1,"created_at":"...","updated_at":"..."}

event: heartbeat
data: {}

data: {"reply_id":"3fa85f64-5717-4562-b3fc-2c963f66afa6",...,"status":"completed","answer":"The vault covers...","sources":[...],"version":3,...}

event: done
data: {"id":"3fa85f64-5717-4562-b3fc-2c963f66afa6"}
```

Python client that handles `connected`/`message`/`done` and ignores keepalives:

```python
import json
import requests

BASE = "https://api.example.com"
API_KEY = "gm_..."
VAULT_ID = "..."
REPLY_ID = "..."

with requests.get(
    f"{BASE}/v1/vaults/{VAULT_ID}/replies/{REPLY_ID}/stream",
    headers={"Authorization": f"Bearer {API_KEY}"},
    stream=True,
) as response:
    response.raise_for_status()

    event = "message"
    data_lines = []

    def flush():
        global event, data_lines
        data = "\n".join(data_lines)
        if event == "connected":
            print("stream connected:", data)
        elif event == "message" and data.strip():
            snapshot = json.loads(data)
            print(f"status={snapshot['status']} version={snapshot['version']}")
            if snapshot["status"] == "completed":
                print("answer:", snapshot["answer"])
        elif event == "done":
            print("stream done:", data)
        event = "message"
        data_lines = []

    for line in response.iter_lines(decode_unicode=True):
        if line is None or line.startswith(":"):
            continue
        if line.startswith("event:"):
            event = line[len("event:"):].strip()
        elif line.startswith("data:"):
            data_lines.append(line[len("data:"):].strip())
        elif line == "":
            flush()

    flush()
```

The same pattern applies to `GET /v1/vaults/:vault_id/jobs/:job_id/stream`
with `JobProgressSnapshot` payloads. To follow a job to completion without
streaming, poll `GET /v1/vaults/:vault_id/jobs/:job_id` until
`status` is `completed`, `failed`, or `cancelled`.

### Pagination

Collection endpoints accept `limit` (default `50`, maximum `200`) and
`offset` (default `0`). Page through results by increasing `offset`:

```
GET /v1/vaults?limit=50&offset=0
GET /v1/vaults?limit=50&offset=50
```

Every page envelope contains `pagination.total` (the total number of
matching resources), so you can stop when `offset + items.length >= total`.

### Errors table

| Status | `_tag` | Typical causes |
| --- | --- | --- |
| `400` | `BadRequest` | Malformed request; semantically invalid input (for example, retrying a reply that is not failed, or an upload whose bytes do not match its manifest). |
| `401` | `Unauthorized` | Missing, invalid, or expired bearer token. |
| `403` | `Forbidden` | No access to the resource, insufficient role, or credential kind not accepted (for example, creating a share with an API key). |
| `404` | `NotFound` | Resource does not exist or is not visible to the caller. |
| `409` | `Conflict` | Id already in use by a different request; state conflict. |
| `422` | `Validation` | Request body, query, path, or header failed schema validation. |
| `503` | `ServiceUnavailable` | A required upstream service is unavailable. |

Every error body has the same shape:

```json
{ "_tag": "Validation", "detail": "Invalid query parameters" }
```

## Endpoint index

| Method | Path | Auth | Group |
| --- | --- | --- | --- |
| GET | `/v1/health` | none | meta |
| POST | `/v1/auth/request-code` | none | auth |
| POST | `/v1/auth/verify-code` | none | auth |
| POST | `/v1/auth/refresh` | none | auth |
| POST | `/v1/auth/passkeys/register-options` | required | auth |
| POST | `/v1/auth/passkeys/register` | required | auth |
| POST | `/v1/auth/passkeys/options` | none | auth |
| POST | `/v1/auth/passkeys/verify` | none | auth |
| GET | `/v1/auth/passkeys` | required | auth |
| DELETE | `/v1/auth/passkeys/:id` | required | auth |
| POST | `/v1/auth/api-keys` | required | auth |
| GET | `/v1/auth/api-keys` | required | auth |
| DELETE | `/v1/auth/api-keys/:key_id` | required | auth |
| DELETE | `/v1/auth/me` | required | auth |
| POST | `/v1/me/refs` | required | refs |
| GET | `/v1/me/refs` | required | refs |
| GET | `/v1/me/refs/doc` | required | refs |
| DELETE | `/v1/me/refs/:reference_id` | required | refs |
| PATCH | `/v1/me/refs/:reference_id` | required | refs |
| GET | `/v1/vaults` | required | vaults |
| POST | `/v1/vaults` | required | vaults |
| POST | `/v1/vaults/draft-hint` | required | vaults |
| GET | `/v1/vaults/:vault_id` | required | vaults |
| GET | `/v1/vaults/:vault_id/config` | required | vaults |
| PATCH | `/v1/vaults/:vault_id/config` | required | vaults |
| GET | `/v1/vaults/:vault_id/members` | required | vaults |
| GET | `/v1/vaults/:vault_id/member-candidates` | required | vaults |
| POST | `/v1/vaults/:vault_id/members` | required | vaults |
| PUT | `/v1/vaults/:vault_id/members/:member_user_id` | required | vaults |
| DELETE | `/v1/vaults/:vault_id/members/:member_user_id` | required | vaults |
| POST | `/v1/vaults/:vault_id/transfer-ownership` | required | vaults |
| DELETE | `/v1/vaults/:vault_id` | required | vaults |
| GET | `/v1/vaults/:vault_id/wiki` | required | wiki |
| GET | `/v1/vaults/:vault_id/wiki/recent` | required | wiki |
| GET | `/v1/vaults/:vault_id/raw/sources` | required | sources |
| POST | `/v1/vaults/:vault_id/raw/sources/query` | required | sources |
| GET | `/v1/vaults/:vault_id/raw/sources/:source_id` | required | documents |
| DELETE | `/v1/vaults/:vault_id/raw/sources/:source_id` | required | sources |
| POST | `/v1/vaults/:vault_id/raw/sources/:source_id/deletion-request` | required | sources |
| GET | `/v1/vaults/:vault_id/proposals` | required | proposals |
| POST | `/v1/vaults/:vault_id/proposals` | required | proposals |
| GET | `/v1/vaults/:vault_id/proposals/:proposal_id` | required | proposals |
| PATCH | `/v1/vaults/:vault_id/proposals/:proposal_id` | required | proposals |
| POST | `/v1/vaults/:vault_id/ingest` | required | ingest |
| POST | `/v1/vaults/:vault_id/ingest/reference` | required | ingest |
| POST | `/v1/vaults/:vault_id/ingest/user-suggestion` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests/check-dupes` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests` | required | ingest |
| GET | `/v1/vaults/:vault_id/file-ingests/:batch_id` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests/:batch_id/resume` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests/:batch_id/files/:hash/complete` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests/:batch_id/commit` | required | ingest |
| POST | `/v1/vaults/:vault_id/file-ingests/:batch_id/files/:hash` | required | ingest (raw route) |
| POST | `/v1/vaults/:vault_id/jobs/url` | required | jobs |
| POST | `/v1/vaults/:vault_id/jobs/:job_id/retry` | required | jobs |
| GET | `/v1/vaults/:vault_id/jobs` | required | jobs |
| GET | `/v1/vaults/:vault_id/jobs/:job_id` | required | jobs |
| GET | `/v1/vaults/:vault_id/jobs/:job_id/stream` | required | jobs |
| POST | `/v1/vaults/:vault_id/compile` | required (owner) | jobs |
| POST | `/v1/vaults/:vault_id/compile/:run_id/cancel` | required (owner) | jobs |
| GET | `/v1/vaults/:vault_id/attention` | required | attention |
| GET | `/v1/costs` | required | costs |
| GET | `/v1/costs/usage` | required | costs |
| GET | `/v1/vaults/:vault_id/costs` | required | costs |
| GET | `/v1/vaults/:vault_id/doc` | required | documents |
| GET | `/v1/vaults/:vault_id/search` | required | documents |
| GET | `/v1/vaults/:vault_id/chunks` | required | documents |
| GET | `/v1/vaults/:vault_id/links` | required | documents |
| POST | `/v1/vaults/:vault_id/sessions/:session_id/exchanges/:exchange_id/promote` | required | sessions |
| GET | `/v1/me/conversations` | required | sessions |
| DELETE | `/v1/me/conversations/:session_id` | required | sessions |
| GET | `/v1/vaults/:vault_id/sessions` | required | sessions |
| GET | `/v1/vaults/:vault_id/sessions/by-origin` | required | sessions |
| GET | `/v1/vaults/:vault_id/sessions/:session_id` | required | sessions |
| PATCH | `/v1/vaults/:vault_id/sessions/:session_id` | required | sessions |
| POST | `/v1/vaults/:vault_id/sessions/:session_id/title` | required | sessions |
| POST | `/v1/vaults/:vault_id/sessions/:session_id/export` | required | sessions |
| POST | `/v1/vaults/:vault_id/replies` | required | replies |
| POST | `/v1/vaults/:vault_id/replies/:reply_id/retry` | required | replies |
| POST | `/v1/vaults/:vault_id/replies/:reply_id/stop` | required | replies |
| GET | `/v1/vaults/:vault_id/replies/:reply_id/stream` | required | replies |
| POST | `/v1/shares` | required | shares |
| GET | `/v1/shares` | required | shares |
| DELETE | `/v1/shares/:share_id` | required | shares |
| GET | `/v1/public/shares/:token` | none | shares |

Unversioned routes outside the table above: `GET /` and `GET /health` both
return `200` with `{"status": "ok"}` and, on a release image, `"release"`.
