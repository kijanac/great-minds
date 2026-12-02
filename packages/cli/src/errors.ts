import { Data } from "effect";

const detail = (error: string | null) => (error === null ? "" : `: ${error}`);

export class NotSignedIn extends Data.TaggedError("NotSignedIn")<{}> {
  override get message() {
    return "not signed in: run gm login --url <server API URL>, set GM_API_KEY and GM_API_URL, or run a Great Minds server on this computer (great-minds init, then great-minds serve)";
  }
}

export class ServerNeeded extends Data.TaggedError("ServerNeeded")<{}> {
  override get message() {
    return "which server? pass --url <server API URL> (such as https://example.com/v1) or set GM_API_URL";
  }
}

export class CredentialsUnreadable extends Data.TaggedError("CredentialsUnreadable")<{
  readonly path: string;
}> {
  override get message() {
    return `cannot read ${this.path}: run gm login to replace it, or gm logout to remove it`;
  }
}

export class InsecureApiUrl extends Data.TaggedError("InsecureApiUrl")<{
  readonly url: string;
}> {
  override get message() {
    return `refusing ${this.url}: the API URL must use https (http only for localhost)`;
  }
}

export class VaultChoiceNeeded extends Data.TaggedError("VaultChoiceNeeded")<{
  readonly count: number;
}> {
  override get message() {
    return this.count === 0
      ? "you have no vaults yet"
      : `you have ${this.count} vaults: choose one with gm vault use <name>, or pass --vault`;
  }
}

export class VaultNotFound extends Data.TaggedError("VaultNotFound")<{
  readonly vault: string;
}> {
  override get message() {
    return `no vault named "${this.vault}" (gm vaults lists yours)`;
  }
}

export class VaultNameAmbiguous extends Data.TaggedError("VaultNameAmbiguous")<{
  readonly vault: string;
  readonly count: number;
}> {
  override get message() {
    return `${this.count} vaults are named "${this.vault}"; use its id`;
  }
}

export class VaultNotAccessible extends Data.TaggedError("VaultNotAccessible")<{
  readonly vault: string;
}> {
  override get message() {
    return `vault ${this.vault} was not found or you cannot access it (gm vaults lists yours)`;
  }
}

export class VaultUseNeedsLogin extends Data.TaggedError("VaultUseNeedsLogin")<{}> {
  override get message() {
    return "gm vault use saves to the credentials from gm login; with GM_API_KEY, set GM_VAULT instead";
  }
}

export class KeyNotRevoked extends Data.TaggedError("KeyNotRevoked")<{
  readonly keyId: string;
  readonly reason: string;
}> {
  override get message() {
    return `could not revoke the saved key (${this.reason}); it is still saved, so run gm logout again or revoke it in Settings: ${this.keyId}`;
  }
}

export class LoginCancelled extends Data.TaggedError("LoginCancelled")<{}> {
  override get message() {
    return "sign-in was cancelled in the browser";
  }
}

export class LoginExpired extends Data.TaggedError("LoginExpired")<{}> {
  override get message() {
    return "the sign-in code expired before it was approved; run gm login again";
  }
}

export class DeviceSignInUnavailable extends Data.TaggedError("DeviceSignInUnavailable")<{
  readonly url: string;
  readonly detail: string;
}> {
  override get message() {
    return `${this.url} could not start a browser sign-in (${this.detail}). On a server without its web app, create a key there with great-minds keys create and run gm login --with-token`;
  }
}

export class SignInEnded extends Data.TaggedError("SignInEnded")<{ readonly url: string }> {
  override get message() {
    return `the sign-in to ${this.url} has ended (revoked, or unused for 90 days); run gm login again`;
  }
}

export class SignInRenewalFailed extends Data.TaggedError("SignInRenewalFailed")<{
  readonly url: string;
  readonly detail: string;
}> {
  override get message() {
    return `could not renew the sign-in to ${this.url} (${this.detail}); try again`;
  }
}

export class SignInNotRevoked extends Data.TaggedError("SignInNotRevoked")<{
  readonly reason: string;
}> {
  override get message() {
    return `could not sign out on the server (${this.reason}); the sign-in is still saved, so run gm logout again`;
  }
}

export class ApiCallFailed extends Data.TaggedError("ApiCallFailed")<{
  readonly status: number;
  readonly body: string;
}> {
  override get message() {
    return `the API answered ${this.status}${this.body === "" ? "" : `: ${this.body.slice(0, 500)}`}`;
  }
}

export class StreamEnded extends Data.TaggedError("StreamEnded")<{
  readonly what: "answer" | "run";
}> {
  override get message() {
    return this.what === "answer"
      ? "the answer stream ended before the answer finished"
      : "the progress stream ended before the run finished";
  }
}

export class ReplyNotCompleted extends Data.TaggedError("ReplyNotCompleted")<{
  readonly status: string;
  readonly error: string | null;
}> {
  override get message() {
    return `the answer ${this.status}${detail(this.error)}`;
  }
}

export class NothingToAdd extends Data.TaggedError("NothingToAdd")<{
  readonly skipped: number;
}> {
  override get message() {
    return this.skipped === 0
      ? "no files found"
      : `nothing new to add (${this.skipped} skipped: already in the vault, repeated or unsupported)`;
  }
}

export class UploadsIncomplete extends Data.TaggedError("UploadsIncomplete")<{
  readonly failed: readonly string[];
  readonly total: number;
}> {
  override get message() {
    return `${this.failed.length} of ${this.total} files did not upload: ${this.failed.join("; ")}`;
  }
}

export class RunStopped extends Data.TaggedError("RunStopped")<{
  readonly headline: string;
  readonly error: string | null;
}> {
  override get message() {
    return `${this.headline}${detail(this.error)}`;
  }
}

export class TokenNotApiKey extends Data.TaggedError("TokenNotApiKey")<{}> {
  override get message() {
    return "that token is not an API key; create one in Settings (or with great-minds keys create) and pass it on stdin";
  }
}

export class TokenRejected extends Data.TaggedError("TokenRejected")<{ readonly url: string }> {
  override get message() {
    return `${this.url} did not accept that API key`;
  }
}

export class McpRelayFailed extends Data.TaggedError("McpRelayFailed")<{
  readonly detail: string;
}> {
  override get message() {
    return this.detail;
  }
}
