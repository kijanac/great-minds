import { hostname } from "node:os";

import { allVaults, errorMessage } from "@great-minds/client";
import { Uuid, type Vault } from "@great-minds/domain";
import { printJson, vaultMatches } from "@great-minds/domain/command-line";
import { Console, Effect, Option, Stdio, Stream } from "effect";
import { Argument, Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CliFetch, connect, type Connection } from "../connection.ts";
import { Credentials, type SavedCredentials } from "../credentials.ts";
import {
  KeyNotRevoked,
  SignInNotRevoked,
  TokenNotApiKey,
  TokenRejected,
  VaultUseNeedsLogin,
} from "../errors.ts";
import { mcp } from "../mcp-relay.ts";
import { awaitDeviceApproval, revokeSignIn, startDeviceSignIn } from "../oauth.ts";
import { chooseVault, jsonFlag, signedInConnection } from "./shared.ts";

type Revocation = "revoked" | "gone" | { readonly failed: string };

const revokeKey = (connection: Connection, keyId: Uuid) =>
  connection.use(connection.api.auth.deleteApiKey({ params: { key_id: keyId } })).pipe(
    Effect.as<Revocation>("revoked"),
    Effect.catchTags({
      NotFound: () => Effect.succeed<Revocation>("gone"),
      Unauthorized: () => Effect.succeed<Revocation>("gone"),
    }),
    Effect.catch((error) => Effect.succeed<Revocation>({ failed: errorMessage(error) })),
  );

type Retirement = "none" | "revoked" | "kept" | { readonly failed: string };

const retire = (previous: SavedCredentials) =>
  Effect.gen(function* () {
    const credential = previous.credential;
    if (credential.kind === "api_key") return "kept" as Retirement;
    const fetch = yield* CliFetch;
    return yield* revokeSignIn(fetch, previous.api_url, credential.refresh_token).pipe(
      Effect.as<Retirement>("revoked"),
      Effect.catch((reason) => Effect.succeed<Retirement>({ failed: reason })),
    );
  });

const reportRetired = (retired: Retirement, previous: SavedCredentials) =>
  typeof retired === "object"
    ? Console.error(
        `Could not sign out the previous sign-in (${retired.failed}); it lapses after 90 days unused.`,
      )
    : retired === "kept" && previous.credential.kind === "api_key"
      ? Console.error(
          `The API key saved before${previous.credential.key_id === null ? "" : ` (${previous.credential.key_id})`} still works; revoke it in Settings if nothing else uses it.`,
        )
      : Effect.void;

const sameServerAs = (saved: Option.Option<SavedCredentials>, apiUrl: string) =>
  Option.filter(saved, (found) => found.api_url === apiUrl);

const keepVault = (sameServer: Option.Option<SavedCredentials>) =>
  Option.getOrNull(Option.flatMap(sameServer, (found) => Option.fromNullishOr(found.vault_id)));

export const login = (input: { readonly url: Option.Option<string> }) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const fetch = yield* CliFetch;
    const saved = yield* credentials.load.pipe(
      Effect.catchTag("CredentialsUnreadable", () => Effect.succeed(Option.none())),
    );
    const apiUrl = yield* credentials.apiUrl(input.url, saved);
    const started = yield* startDeviceSignIn(fetch, apiUrl, hostname().slice(0, 100));
    yield* Console.error(
      `To sign in, open:\n  ${started.verification_uri_complete}\nand check it shows this code: ${started.user_code}\n\nWaiting for approval…`,
    );
    const tokens = yield* awaitDeviceApproval(
      fetch,
      apiUrl,
      started.device_code,
      started.interval ?? 5,
    );
    const sameServer = sameServerAs(saved, apiUrl);
    yield* credentials.save({
      api_url: apiUrl,
      vault_id: keepVault(sameServer),
      credential: yield* credentials.oauthCredential(tokens),
    });
    const session = yield* connect(apiUrl, Effect.succeed(tokens.access_token));
    const me = yield* Effect.option(session.use(session.api.auth.getMe()));
    const who = Option.match(me, {
      onNone: () => "",
      onSome: (found) => ` as ${found.email ?? "this server's local account"}`,
    });
    yield* Console.log(`Signed in${who}. Saved the sign-in to ${credentials.path}.`);
    if (credentials.keyFromEnvironment)
      yield* Console.error(
        "GM_API_KEY is set and takes precedence over this sign-in until you unset it.",
      );
    if (Option.isSome(sameServer))
      yield* reportRetired(yield* retire(sameServer.value), sameServer.value);
  });

export const loginWithToken = (input: { readonly url: Option.Option<string> }) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const stdio = yield* Stdio.Stdio;
    const saved = yield* credentials.load.pipe(
      Effect.catchTag("CredentialsUnreadable", () => Effect.succeed(Option.none())),
    );
    const apiUrl = yield* credentials.apiUrl(input.url, saved);
    if (yield* stdio.stdinIsTerminal)
      yield* Console.error("Paste the API key, then press Enter and Ctrl-D:");
    const token = (yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
      Effect.orDie,
    )).trim();
    if (!token.startsWith("gm_")) return yield* new TokenNotApiKey();
    const connection = yield* connect(apiUrl, Effect.succeed(token));
    const me = yield* connection
      .use(connection.api.auth.getMe())
      .pipe(Effect.catchTag("Unauthorized", () => Effect.fail(new TokenRejected({ url: apiUrl }))));
    if (me.key === null) return yield* new TokenNotApiKey();
    const sameServer = sameServerAs(saved, apiUrl);
    yield* credentials.save({
      api_url: apiUrl,
      vault_id: keepVault(sameServer),
      credential: { kind: "api_key", key: token, key_id: me.key.key_id },
    });
    yield* Console.log(
      `Signed in as ${me.email ?? "this server's local account"}. Saved the key to ${credentials.path}.`,
    );
    const previous = Option.filter(
      sameServer,
      (found) => found.credential.kind !== "api_key" || found.credential.key !== token,
    );
    if (Option.isSome(previous))
      yield* reportRetired(yield* retire(previous.value), previous.value);
    if (credentials.keyFromEnvironment)
      yield* Console.error(
        "GM_API_KEY is set and takes precedence over this key until you unset it.",
      );
  });

const launchBrowser = (url: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const program = process.platform === "darwin" ? "open" : "xdg-open";
    const code = yield* spawner.exitCode(
      ChildProcess.make(program, [url], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }),
    );
    return code === 0;
  }).pipe(Effect.catchTag("PlatformError", () => Effect.succeed(false)));

export const open = () =>
  Effect.gen(function* () {
    const { connection, signedIn } = yield* signedInConnection;
    const url = yield* connection.use(connection.api.auth.createSignInLink()).pipe(
      Effect.map((link) => link.url),
      Effect.catchTag("Forbidden", () => Effect.succeed(new URL(signedIn.apiUrl).origin)),
    );
    const opened = yield* launchBrowser(url);
    yield* Console.error(opened ? `Opened ${url}` : `Open this in your browser:\n  ${url}`);
  });

export const logout = () =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    if (credentials.keyFromEnvironment)
      yield* Console.error(
        "GM_API_KEY is set; gm logout cannot revoke it. Revoke that key in Settings and unset it.",
      );
    const loaded = yield* Effect.result(credentials.load);
    if (loaded._tag === "Failure") {
      yield* credentials.clear;
      return yield* Console.log(`Removed the unreadable ${credentials.path}.`);
    }
    if (Option.isNone(loaded.success)) return yield* Console.log("Not signed in on this computer.");
    const saved = loaded.success.value;
    const credential = saved.credential;
    if (credential.kind === "oauth") {
      const fetch = yield* CliFetch;
      yield* revokeSignIn(fetch, saved.api_url, credential.refresh_token).pipe(
        Effect.mapError((reason) => new SignInNotRevoked({ reason })),
      );
      yield* credentials.clear;
      return yield* Console.log(
        "Signed out: the sign-in was revoked and removed from this computer.",
      );
    }
    if (credential.key_id === null) {
      yield* credentials.clear;
      return yield* Console.log(
        "Removed the saved key from this computer; it has no recorded id, so revoke it in Settings.",
      );
    }
    const revoked = yield* revokeKey(
      yield* connect(saved.api_url, Effect.succeed(credential.key)),
      credential.key_id,
    );
    if (typeof revoked === "object")
      return yield* new KeyNotRevoked({ keyId: credential.key_id, reason: revoked.failed });
    yield* credentials.clear;
    yield* Console.log(
      revoked === "revoked"
        ? "Signed out: the key was revoked and removed from this computer."
        : "Signed out: the key no longer worked; removed it from this computer.",
    );
  });

export const listVaults = (input: { readonly json: boolean }) =>
  Effect.gen(function* () {
    const { connection, signedIn } = yield* signedInConnection;
    const { items, roles } = yield* connection.use(allVaults(connection.api));
    const isDefault = (vault: Vault) =>
      Option.isSome(signedIn.vault) && vaultMatches(vault, signedIn.vault.value);
    if (input.json)
      return yield* printJson(
        items.map((vault) => ({
          ...vault,
          role: roles[vault.id] ?? null,
          default: isDefault(vault),
        })),
      );
    if (items.length === 0) return yield* Console.log("No vaults.");
    for (const vault of items)
      yield* Console.log(
        `${isDefault(vault) ? "*" : " "} ${vault.name}  (${(roles[vault.id] ?? "member").toLowerCase()})  ${vault.id}`,
      );
  });

export const useVault = (input: { readonly vault: string }) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const saved = yield* credentials.load;
    if (Option.isNone(saved) || credentials.keyFromEnvironment)
      return yield* new VaultUseNeedsLogin();
    const connection = yield* connect(saved.value.api_url, credentials.tokenOf(saved.value));
    const vaultId = yield* chooseVault(connection, Option.some(input.vault));
    yield* credentials.save({ ...saved.value, vault_id: vaultId });
    yield* Console.log(`Default vault set to ${input.vault}.`);
    if (credentials.vaultFromEnvironment)
      yield* Console.error("GM_VAULT is set and takes precedence until you unset it.");
  });

export const accountCommands = [
  Command.make(
    "login",
    {
      url: Flag.String("url").pipe(
        Flag.withDescription(
          "Server API URL, such as https://example.com/v1; needed the first time, then remembered",
        ),
        Flag.optional,
      ),
      withToken: Flag.Boolean("with-token").pipe(
        Flag.withDescription("Read an API key from standard input instead of using the browser"),
        Flag.withDefault(false),
      ),
    },
    (input) =>
      Effect.gen(function* () {
        return input.withToken ? yield* loginWithToken(input) : yield* login(input);
      }),
  ).pipe(
    Command.withDescription(
      "Sign in by approving this computer in your browser, or pass an API key with --with-token",
    ),
  ),
  Command.make("mcp", {}, mcp).pipe(
    Command.withDescription(
      "Serve MCP over standard input/output for an agent, using the server gm is connected to",
    ),
  ),
  Command.make("open", {}, open).pipe(
    Command.withDescription(
      "Open Great Minds in your browser, signed in when connected to this computer's server",
    ),
  ),
  Command.make("logout", {}, logout).pipe(
    Command.withDescription("Revoke this computer's API key and forget it"),
  ),
  Command.make("vaults", { json: jsonFlag }, listVaults).pipe(
    Command.withDescription("List your vaults (* marks the default)"),
  ),
  Command.make("vault").pipe(
    Command.withDescription("Choose the default vault"),
    Command.withSubcommands([
      Command.make(
        "use",
        {
          vault: Argument.String("vault").pipe(Argument.withDescription("Vault name or id")),
        },
        useVault,
      ).pipe(Command.withDescription("Set the default vault for later commands")),
    ]),
  ),
];
