import { connect } from "node:net";
import { homedir } from "node:os";

import { Uuid } from "@great-minds/domain";
import { Config, Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";

import { CredentialsUnreadable, InsecureApiUrl, NotSignedIn, ServerNeeded } from "./errors.ts";

export const SavedCredentials = Schema.Struct({
  api_url: Schema.String,
  api_key: Schema.String,
  api_key_id: Schema.NullOr(Uuid),
  vault_id: Schema.NullOr(Uuid),
});
export type SavedCredentials = typeof SavedCredentials.Type;

export type SignedIn = {
  readonly apiUrl: string;
  readonly apiKey: string | null;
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

const makeCredentials = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configDir = yield* setting("GM_CONFIG_DIR");
  const envKey = yield* setting("GM_API_KEY");
  const envUrl = yield* setting("GM_API_URL");
  const envVault = yield* setting("GM_VAULT");
  const directory = path.resolve(
    Option.getOrElse(configDir, () => path.join(homedir(), ".config", "great-minds")),
  );
  const file = path.join(directory, "credentials.json");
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
        apiKey: Option.getOrNull(envKey),
        vault: envVault,
        socket: Option.some(socket),
      } satisfies SignedIn;
    if (Option.isNone(envKey) && Option.isNone(saved)) return yield* new NotSignedIn();
    const url = yield* apiUrl(Option.none(), saved);
    const sameServer = Option.filter(saved, (found) => found.api_url === url);
    const apiKey = Option.orElse(envKey, () => Option.map(sameServer, (found) => found.api_key));
    if (Option.isNone(apiKey)) return yield* new NotSignedIn();
    const savedVault = Option.isSome(envKey)
      ? Option.none()
      : Option.flatMap(sameServer, (found) => Option.fromNullishOr(found.vault_id));
    return {
      apiUrl: url,
      apiKey: apiKey.value,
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
  } satisfies CredentialsShape;
});

export const CredentialsLive = Layer.effect(Credentials, makeCredentials);
