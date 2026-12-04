import { connect } from "node:net";
import { homedir } from "node:os";

import { Uuid } from "@great-minds/domain";
import {
  Clock,
  Config,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schedule,
  Schema,
} from "effect";

import { CliFetch } from "./connection.ts";
import {
  CredentialsUnreadable,
  InsecureApiUrl,
  NotSignedIn,
  ServerNeeded,
  type SignInEnded,
  type SignInRenewalFailed,
} from "./errors.ts";
import { renewTokens, type Tokens } from "./oauth.ts";

const ApiKeyCredential = Schema.Struct({
  kind: Schema.Literal("api_key"),
  key: Schema.String,
  key_id: Schema.NullOr(Uuid),
});

const OAuthCredential = Schema.Struct({
  kind: Schema.Literal("oauth"),
  access_token: Schema.String,
  refresh_token: Schema.String,
  expires_at: Schema.Number,
});

export const SavedCredentials = Schema.Struct({
  api_url: Schema.String,
  vault_id: Schema.NullOr(Uuid),
  credential: Schema.Union([ApiKeyCredential, OAuthCredential]),
});
export type SavedCredentials = typeof SavedCredentials.Type;
export type SavedCredential = SavedCredentials["credential"];

type TokenFailure = SignInEnded | SignInRenewalFailed | CredentialsUnreadable;

export type SignedIn = {
  readonly apiUrl: string;
  readonly token: Effect.Effect<string | null, TokenFailure>;
  readonly vault: Option.Option<string>;
  readonly socket: Option.Option<string>;
};

export interface CredentialsShape {
  readonly path: string;
  readonly keyFromEnvironment: boolean;
  readonly vaultFromEnvironment: boolean;
  readonly load: Effect.Effect<Option.Option<SavedCredentials>, CredentialsUnreadable>;
  readonly save: (credentials: SavedCredentials) => Effect.Effect<void>;
  readonly clear: Effect.Effect<void>;
  readonly apiUrl: (
    flag: Option.Option<string>,
    saved: Option.Option<SavedCredentials>,
  ) => Effect.Effect<string, InsecureApiUrl | ServerNeeded>;
  readonly signedIn: Effect.Effect<
    SignedIn,
    NotSignedIn | CredentialsUnreadable | InsecureApiUrl | ServerNeeded
  >;
  readonly tokenOf: (saved: SavedCredentials) => Effect.Effect<string, TokenFailure>;
  readonly oauthCredential: (tokens: Tokens) => Effect.Effect<SavedCredential>;
}

export class Credentials extends Context.Service<Credentials, CredentialsShape>()(
  "@great-minds/cli/Credentials",
) {}

const decodeSaved = Schema.decodeUnknownEffect(Schema.fromJsonString(SavedCredentials));
const encodeSaved = Schema.encodeSync(Schema.fromJsonString(SavedCredentials));
const setting = (name: string) => Config.option(Config.NonEmptyString(name));
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const isAllowedUrl = (url: string) => {
  if (!URL.canParse(url)) return false;
  const parsed = new URL(url);
  return (
    parsed.protocol === "https:" || (parsed.protocol === "http:" && localHosts.has(parsed.hostname))
  );
};
const RENEW_BEFORE_MS = 60_000;
const STALE_LOCK_MS = 30_000;

class LockHeld extends Data.TaggedError("LockHeld")<{}> {}

const makeCredentials = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fetch = yield* CliFetch;
  const configDir = yield* setting("GM_CONFIG_DIR");
  const envKey = yield* setting("GM_API_KEY");
  const envUrl = yield* setting("GM_API_URL");
  const envVault = yield* setting("GM_VAULT");
  const directory = path.resolve(
    Option.getOrElse(configDir, () => path.join(homedir(), ".config", "great-minds")),
  );
  const file = path.join(directory, "credentials.json");
  const lockFile = path.join(directory, "credentials.lock");
  const socket = path.join(directory, "server.sock");

  const load = Effect.gen(function* () {
    const exists = yield* fs.exists(file).pipe(Effect.orDie);
    if (!exists) return Option.none();
    const text = yield* fs.readFileString(file).pipe(Effect.orDie);
    return Option.some(
      yield* decodeSaved(text).pipe(
        Effect.mapError(() => new CredentialsUnreadable({ path: file })),
      ),
    );
  });

  const save = (credentials: SavedCredentials) =>
    Effect.gen(function* () {
      yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* fs.chmod(directory, 0o700);
      const temporary = path.join(directory, `credentials.${crypto.randomUUID()}.tmp`);
      yield* fs.writeFileString(temporary, `${encodeSaved(credentials)}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      yield* fs.rename(temporary, file);
    }).pipe(Effect.orDie);

  const clear = fs.remove(file, { force: true }).pipe(Effect.orDie);

  const acquireLock = Effect.gen(function* () {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 }).pipe(Effect.orDie);
    const created = yield* fs
      .writeFileString(lockFile, `${process.pid}\n`, { flag: "wx", mode: 0o600 })
      .pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason._tag === "AlreadyExists",
          () => Effect.succeed(false),
        ),
        Effect.orDie,
      );
    if (created) return;
    const info = yield* Effect.option(fs.stat(lockFile));
    const now = yield* Clock.currentTimeMillis;
    const age = Option.flatMap(info, (found) => found.mtime).pipe(
      Option.map((mtime) => now - mtime.getTime()),
    );
    if (Option.isSome(age) && age.value > STALE_LOCK_MS)
      yield* fs.remove(lockFile, { force: true }).pipe(Effect.orDie);
    return yield* new LockHeld();
  }).pipe(Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 150 }), Effect.orDie);

  const withLock = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      acquireLock,
      () => effect,
      () => fs.remove(lockFile, { force: true }).pipe(Effect.orDie),
    );

  const oauthCredential = (tokens: Tokens) =>
    Effect.map(Clock.currentTimeMillis, (now) => ({
      kind: "oauth" as const,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: now + tokens.expires_in * 1000,
    }));

  const fresh = (credential: SavedCredential, now: number) =>
    credential.kind === "api_key"
      ? Option.some(credential.key)
      : credential.expires_at - RENEW_BEFORE_MS > now
        ? Option.some(credential.access_token)
        : Option.none();

  const tokenOf = (saved: SavedCredentials) =>
    Effect.gen(function* () {
      const current = fresh(saved.credential, yield* Clock.currentTimeMillis);
      if (Option.isSome(current)) return current.value;
      return yield* withLock(
        Effect.gen(function* () {
          const latest = Option.filter(
            yield* load,
            (found) => found.api_url === saved.api_url,
          ).pipe(Option.getOrElse(() => saved));
          const ready = fresh(latest.credential, yield* Clock.currentTimeMillis);
          if (Option.isSome(ready)) return ready.value;
          if (latest.credential.kind !== "oauth") return latest.credential.key;
          const renewed = yield* renewTokens(
            fetch,
            latest.api_url,
            latest.credential.refresh_token,
          );
          const credential = yield* oauthCredential(renewed);
          yield* save({ ...latest, credential });
          return renewed.access_token;
        }),
      );
    });

  const apiUrl = (flag: Option.Option<string>, saved: Option.Option<SavedCredentials>) => {
    const url = Option.orElse(
      Option.orElse(flag, () => envUrl),
      () => Option.map(saved, (found) => found.api_url),
    );
    if (Option.isNone(url)) return Effect.fail(new ServerNeeded());
    return isAllowedUrl(url.value)
      ? Effect.succeed(url.value)
      : Effect.fail(new InsecureApiUrl({ url: url.value }));
  };

  const localServer = Effect.callback<boolean>((resume) => {
    const probe = connect(socket);
    probe.once("connect", () => {
      probe.destroy();
      resume(Effect.succeed(true));
    });
    probe.once("error", () => resume(Effect.succeed(false)));
  });

  const signedIn = Effect.gen(function* () {
    const saved = yield* load;
    if (Option.isNone(envUrl) && Option.isNone(saved) && (yield* localServer))
      return {
        apiUrl: "http://localhost/v1",
        token: Effect.succeed(Option.getOrNull(envKey)),
        vault: envVault,
        socket: Option.some(socket),
      } satisfies SignedIn;
    if (Option.isNone(envKey) && Option.isNone(saved)) return yield* new NotSignedIn();
    const url = yield* apiUrl(Option.none(), saved);
    const sameServer = Option.filter(saved, (found) => found.api_url === url);
    if (Option.isNone(envKey) && Option.isNone(sameServer)) return yield* new NotSignedIn();
    const savedVault = Option.isSome(envKey)
      ? Option.none()
      : Option.flatMap(sameServer, (found) => Option.fromNullishOr(found.vault_id));
    return {
      apiUrl: url,
      token: Option.match(envKey, {
        onSome: (key) => Effect.succeed<string | null>(key),
        onNone: () =>
          Effect.gen(function* () {
            const latest = yield* load;
            const current = Option.filter(latest, (found) => found.api_url === url);
            if (Option.isNone(current)) return null;
            return yield* tokenOf(current.value);
          }),
      }),
      vault: Option.orElse(envVault, () => savedVault),
      socket: Option.none(),
    } satisfies SignedIn;
  });

  return {
    path: file,
    keyFromEnvironment: Option.isSome(envKey),
    vaultFromEnvironment: Option.isSome(envVault),
    load,
    save,
    clear,
    apiUrl,
    signedIn,
    tokenOf,
    oauthCredential,
  } satisfies CredentialsShape;
});

export const CredentialsLive = Layer.effect(Credentials, makeCredentials);
