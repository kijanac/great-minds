import { Data } from "effect";

const detail = (error: string | null) => (error === null ? "" : `: ${error}`);

export class NotSignedIn extends Data.TaggedError("NotSignedIn")<{}> {
  override readonly message =
    "not signed in: run gm login --url <server API URL>, set GM_API_KEY and GM_API_URL, or run a Great Minds server on this computer (great-minds init, then great-minds serve)";
}

export class ServerNeeded extends Data.TaggedError("ServerNeeded")<{}> {
  override readonly message =
    "which server? pass --url <server API URL> (such as https://example.com/v1) or set GM_API_URL";
}

export class CredentialsUnreadable extends Data.TaggedError("CredentialsUnreadable")<{
  readonly path: string;
}> {
  override readonly message = `cannot read ${this.path}: run gm login to replace it, or gm logout to remove it`;
}

export class InsecureApiUrl extends Data.TaggedError("InsecureApiUrl")<{
  readonly url: string;
}> {
  override readonly message = `refusing ${this.url}: the API URL must use https (http only for localhost)`;
}

export class VaultChoiceNeeded extends Data.TaggedError("VaultChoiceNeeded")<{
  readonly count: number;
}> {
  override readonly message =
    this.count === 0
      ? "you have no vaults yet"
      : `you have ${this.count} vaults: choose one with gm vault use <name>, or pass --vault`;
}

export class VaultNotFound extends Data.TaggedError("VaultNotFound")<{
  readonly vault: string;
}> {
  override readonly message = `no vault named "${this.vault}" (gm vaults lists yours)`;
}

export class VaultNameAmbiguous extends Data.TaggedError("VaultNameAmbiguous")<{
  readonly vault: string;
  readonly count: number;
}> {
  override readonly message = `${this.count} vaults are named "${this.vault}"; use its id`;
}

export class VaultNotAccessible extends Data.TaggedError("VaultNotAccessible")<{
  readonly vault: string;
}> {
  override readonly message = `vault ${this.vault} was not found or you cannot access it (gm vaults lists yours)`;
}

export class VaultUseNeedsLogin extends Data.TaggedError("VaultUseNeedsLogin")<{}> {
  override readonly message =
    "gm vault use saves to the credentials from gm login; with GM_API_KEY, set GM_VAULT instead";
}

export class KeyNotRevoked extends Data.TaggedError("KeyNotRevoked")<{
  readonly keyId: string;
  readonly reason: string;
}> {
  override readonly message = `could not revoke the saved key (${this.reason}); it is still saved, so run gm logout again or revoke it in Settings: ${this.keyId}`;
}

export class LoginCancelled extends Data.TaggedError("LoginCancelled")<{}> {
  override readonly message = "sign-in was cancelled in the browser";
}

export class LoginExpired extends Data.TaggedError("LoginExpired")<{}> {
  override readonly message = "the sign-in code expired before it was approved; run gm login again";
}

export class DeviceSignInUnavailable extends Data.TaggedError("DeviceSignInUnavailable")<{
  readonly url: string;
  readonly detail: string;
}> {
  override readonly message = `${this.url} could not start a browser sign-in (${this.detail}). On a server without its web app, create a key there with great-minds keys create and run gm login --with-token`;
}

export class SignInEnded extends Data.TaggedError("SignInEnded")<{ readonly url: string }> {
  override readonly message = `the sign-in to ${this.url} has ended (revoked, or unused for 90 days); run gm login again`;
}

export class SignInRenewalFailed extends Data.TaggedError("SignInRenewalFailed")<{
  readonly url: string;
  readonly detail: string;
}> {
  override readonly message = `could not renew the sign-in to ${this.url} (${this.detail}); try again`;
}

export class SignInNotRevoked extends Data.TaggedError("SignInNotRevoked")<{
  readonly reason: string;
}> {
  override readonly message = `could not sign out on the server (${this.reason}); the sign-in is still saved, so run gm logout again`;
}

export class ApiCallFailed extends Data.TaggedError("ApiCallFailed")<{
  readonly status: number;
  readonly body: string;
}> {
  override readonly message = `the API answered ${this.status}${this.body === "" ? "" : `: ${this.body.slice(0, 500)}`}`;
}

export class StreamEnded extends Data.TaggedError("StreamEnded")<{
  readonly what: "answer" | "run";
}> {
  override readonly message =
    this.what === "answer"
      ? "the answer stream ended before the answer finished"
      : "the progress stream ended before the run finished";
}

export class ReplyNotCompleted extends Data.TaggedError("ReplyNotCompleted")<{
  readonly status: string;
  readonly error: string | null;
}> {
  override readonly message = `the answer ${this.status}${detail(this.error)}`;
}

export class NothingToAdd extends Data.TaggedError("NothingToAdd")<{
  readonly skipped: number;
}> {
  override readonly message =
    this.skipped === 0
      ? "no files found"
      : `nothing new to add (${this.skipped} skipped: already in the vault, repeated or unsupported)`;
}

export class UploadsIncomplete extends Data.TaggedError("UploadsIncomplete")<{
  readonly failed: readonly string[];
  readonly total: number;
}> {
  override readonly message = `${this.failed.length} of ${this.total} files did not upload: ${this.failed.join("; ")}`;
}

export class RunStopped extends Data.TaggedError("RunStopped")<{
  readonly headline: string;
  readonly error: string | null;
}> {
  override readonly message = `${this.headline}${detail(this.error)}`;
}

export class TokenNotApiKey extends Data.TaggedError("TokenNotApiKey")<{}> {
  override readonly message =
    "that token is not an API key; create one in Settings (or with great-minds keys create) and pass it on stdin";
}

export class TokenRejected extends Data.TaggedError("TokenRejected")<{ readonly url: string }> {
  override readonly message = `${this.url} did not accept that API key`;
}

export class McpRelayFailed extends Data.TaggedError("McpRelayFailed")<{
  readonly detail: string;
}> {
  override readonly message = this.detail;
}
