import { homedir } from "node:os";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AccountMigration,
  logMigrationResult,
  VaultFiles,
  vaultMemberships,
  vaults,
} from "@great-minds/database";
import {
  type ApiKey,
  causeFields,
  Email,
  failedCause,
  unlessInterrupted,
  Uuid,
} from "@great-minds/domain";
import { printJson, reportFailure, vaultMatches } from "@great-minds/domain/command-line";
import { and, eq, isNull } from "drizzle-orm";
import { Config, Console, Data, Effect, Layer, Option, Path, type Redacted } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import manifest from "../package.json" with { type: "json" };

import { makeAppLayers } from "./app-layer.ts";
import { AuthService, AuthServiceLive } from "./accounts/auth.ts";
import { ClockLive, ClockService } from "./platform/clock.ts";
import { AppConfig, AppConfigLive } from "./platform/config.ts";
import { DatabaseConnectionLive, databaseFiles } from "./platform/db.ts";
import { JsonLoggerLive, logError, logInfo } from "./platform/logging.ts";
import { HttpClientLive } from "./platform/http.ts";
import { MailerLive } from "./platform/mailer.ts";
import { RandomBytesLive } from "./platform/random.ts";
import { DefaultVaultLive } from "./vaults/vaults.ts";
import { openServer } from "./server.ts";
import { ensureStorageReady } from "./platform/storage.ts";

class UserNotFound extends Data.TaggedError("UserNotFound")<{ readonly email: string }> {
  override readonly message = `no active user with email ${this.email}`;
}

class KeyScopeInvalid extends Data.TaggedError("KeyScopeInvalid")<{ readonly detail: string }> {
  override readonly message = this.detail;
}

const migrate = (databaseUrl: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    yield* logMigrationResult(yield* AccountMigration);
    for (const [vaultId, result] of yield* (yield* VaultFiles).migrations)
      yield* logMigrationResult(result, vaultId);
  }).pipe(Effect.provide(databaseFiles(databaseUrl, { migrate: true, readers: 1 })));

const serve = Effect.gen(function* () {
  const config = yield* AppConfig;
  yield* migrate(config.databaseUrl);
  yield* ensureStorageReady(config);
  yield* logInfo("storage_ready", { backend: config.storage.kind });
  const layers = makeAppLayers({ config: Layer.succeed(AppConfig, config) });
  const configDir = yield* Config.option(Config.NonEmptyString("GM_CONFIG_DIR"));
  const path = yield* Path.Path;
  const localSocket = path.join(
    Option.getOrElse(configDir, () => path.join(homedir(), ".config", "great-minds")),
    "server.sock",
  );
  const url = yield* openServer({
    layer: Layer.mergeAll(layers.app, layers.reconcilerLoop),
    localSocket,
  });
  yield* logInfo("server_listening", { url });
  yield* Effect.never;
}).pipe(
  Effect.scoped,
  Effect.provide(AppConfigLive),
  Effect.catchCause(
    unlessInterrupted((cause) =>
      logError("server_failed", causeFields(cause)).pipe(
        Effect.andThen(Effect.sync(() => (process.exitCode = 1))),
      ),
    ),
  ),
  Effect.provide(JsonLoggerLive),
);

const AdminBase = Layer.mergeAll(
  DatabaseConnectionLive,
  ClockLive,
  RandomBytesLive,
  JsonLoggerLive,
  HttpClientLive,
).pipe(Layer.provideMerge(AppConfigLive));

const AdminLive = AuthServiceLive.pipe(
  Layer.provideMerge(Layer.mergeAll(MailerLive, DefaultVaultLive)),
  Layer.provideMerge(AdminBase),
);

const existingUser = (email: Email) =>
  Effect.flatMap(AuthService, (auth) =>
    Effect.flatMap(auth.findUser(email), (found) =>
      Option.isSome(found) ? Effect.succeed(found.value) : Effect.fail(new UserNotFound({ email })),
    ),
  );

const emailFlag = Flag.String("email").pipe(
  Flag.withSchema(Email),
  Flag.withDescription("The user's email address"),
);

const serveCommand = Command.make("serve", {}, () => serve).pipe(
  Command.withDescription("Run migrations, then serve the API and background work"),
);

const migrateCommand = Command.make("migrate", {}, () =>
  Effect.flatMap(Config.Redacted("DATABASE_URL"), migrate).pipe(Effect.provide(JsonLoggerLive)),
).pipe(Command.withDescription("Apply database migrations and exit (needs only DATABASE_URL)"));

const sponsoredFlag = Flag.Boolean("sponsored").pipe(
  Flag.withDescription("Let the account use this server's models"),
  Flag.withDefault(false),
);

const jsonFlag = Flag.Boolean("json").pipe(
  Flag.withDescription("Print JSON instead of text"),
  Flag.withDefault(false),
);

const day = (date: Date) => date.toISOString().slice(0, 10);

const userVaults = (userId: Uuid) =>
  Effect.flatMap(VaultFiles, (vaultFiles) =>
    Effect.flatMap(vaultFiles.all, (files) =>
      Effect.map(
        Effect.forEach(files, (db) =>
          db.query((d) =>
            d
              .select({ id: vaults.id, name: vaults.name })
              .from(vaultMemberships)
              .crossJoin(vaults)
              .where(and(eq(vaultMemberships.userId, userId), isNull(vaults.deletedAt))),
          ),
        ),
        (perFile) => perFile.flat(),
      ),
    ),
  );

const chooseVault = (
  reachable: ReadonlyArray<{ readonly id: Uuid; readonly name: string }>,
  wanted: string,
) => {
  const matches = reachable.filter((vault) => vaultMatches(vault, wanted));
  const [match, ...others] = matches;
  if (match !== undefined && others.length === 0) return Effect.succeed(match.id);
  return Effect.fail(
    new KeyScopeInvalid({
      detail:
        match === undefined
          ? `the user has no vault named "${wanted}"`
          : `${matches.length} vaults are named "${wanted}"; use its id`,
    }),
  );
};

const scopeText = (key: ApiKey, names: ReadonlyMap<string, string>, now: Date) => {
  const reach =
    key.vault_ids === null
      ? "all vaults"
      : key.vault_ids.map((id) => names.get(id) ?? id).join(", ");
  const can =
    key.can_ask && key.can_change
      ? "ask, change"
      : key.can_ask
        ? "ask"
        : key.can_change
          ? "change"
          : "read only";
  const expiry =
    key.expires_at === null
      ? "never expires"
      : `${key.expires_at <= now ? "expired" : "expires"} ${day(key.expires_at)}`;
  const used = key.last_used_at === null ? "never used" : `used ${day(key.last_used_at)}`;
  return [reach, can, expiry, used].join(" · ");
};

const usersCreateCommand = Command.make(
  "create",
  { email: emailFlag, sponsored: sponsoredFlag },
  ({ email, sponsored }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      const userId = yield* auth.ensureUser(email);
      if (sponsored) yield* auth.setSponsored(userId, true);
      yield* Console.log(`${email} ${userId}`);
    }).pipe(Effect.provide(AdminLive)),
).pipe(Command.withDescription("Create a user (if new) with their default vault"));

const initCommand = Command.make(
  "init",
  {
    email: emailFlag.pipe(
      Flag.withDescription(
        "Make the user with this email (created if new) the local owner; without it, an account with no email",
      ),
      Flag.optional,
    ),
    sponsored: sponsoredFlag,
  },
  ({ email, sponsored }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      const change = yield* auth.setLocalOwner(email);
      if (sponsored) yield* auth.setSponsored(change.userId, true);
      const owner = Option.getOrElse(email, () => "this server's local account");
      if (Option.isSome(change.replaced))
        yield* Console.error(
          `${change.replaced.value.email ?? "The previous account"} is no longer this server's local owner.`,
        );
      yield* Console.log(
        `${owner} owns this server locally: gm on this computer uses it without signing in.`,
      );
    }).pipe(Effect.provide(AdminLive)),
).pipe(
  Command.withDescription(
    "Set this server's local owner, used by gm on the same computer without signing in",
  ),
);

const sponsorCommand = (sponsored: boolean) =>
  Command.make(sponsored ? "sponsor" : "unsponsor", { email: emailFlag }, ({ email }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      yield* auth.setSponsored(yield* existingUser(email), sponsored);
      yield* Console.log(
        sponsored
          ? `${email} can now use this server's models.`
          : `${email} can no longer use this server's models.`,
      );
    }).pipe(Effect.provide(AdminLive)),
  ).pipe(
    Command.withDescription(
      sponsored
        ? "Let a user's actions use this server's models (asking, search, Updates, adding documents)"
        : "Stop a user's actions from using this server's models",
    ),
  );

const adminCommand = (admin: boolean) =>
  Command.make(admin ? "admin" : "unadmin", { email: emailFlag }, ({ email }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      yield* auth.setAdmin(yield* existingUser(email), admin);
      yield* Console.log(
        admin
          ? `${email} can now manage who may use this server.`
          : `${email} can no longer manage who may use this server.`,
      );
    }).pipe(Effect.provide(AdminLive)),
  ).pipe(
    Command.withDescription(
      admin
        ? "Let a user grant and remove access to this server in Settings"
        : "Stop a user from managing access to this server",
    ),
  );

const usersListCommand = Command.make("list", { json: jsonFlag }, ({ json }) =>
  Effect.gen(function* () {
    const auth = yield* AuthService;
    const users = yield* auth.listUsers();
    if (json)
      return yield* printJson(
        users.map((user) => ({
          email: user.email,
          sponsored: user.sponsored,
          created_at: user.createdAt,
        })),
      );
    for (const user of users)
      yield* Console.log(
        `${user.sponsored ? "sponsored  " : "-          "}${day(user.createdAt)}  ${user.email ?? "(no email)"}`,
      );
  }).pipe(Effect.provide(AdminLive)),
).pipe(Command.withDescription("List users and whether each is sponsored"));

const usersCodeCommand = Command.make("code", { email: emailFlag }, ({ email }) =>
  Effect.gen(function* () {
    const auth = yield* AuthService;
    yield* existingUser(email);
    const code = yield* auth.issueSignInCode(email);
    yield* Console.log(code);
    yield* Console.error(`One-time sign-in code for ${email}. It works once and expires soon.`);
  }).pipe(Effect.provide(AdminLive)),
).pipe(
  Command.withDescription(
    "Print a one-time sign-in code for an existing user, without sending email",
  ),
);

const keysCreateCommand = Command.make(
  "create",
  {
    email: emailFlag,
    label: Flag.String("label").pipe(
      Flag.withDescription("Name shown in Settings"),
      Flag.withDefault("created on the server"),
    ),
    sponsored: sponsoredFlag,
    vault: Flag.String("vault").pipe(
      Flag.atLeast(0),
      Flag.withDescription(
        "Limit the key to this vault, by name or id; repeat for more (default: all the user's vaults)",
      ),
    ),
    ask: Flag.Boolean("ask").pipe(
      Flag.withDescription("Let the key ask questions, which uses models (--no-ask forbids it)"),
      Flag.withDefault(true),
    ),
    change: Flag.Boolean("change").pipe(
      Flag.withDescription("Let the key add documents and make changes (--no-change forbids it)"),
      Flag.withDefault(true),
    ),
    expires: Flag.Date("expires").pipe(
      Flag.withDescription(
        "Stop accepting the key from this date or time, e.g. 2027-01-31 (default: never)",
      ),
      Flag.optional,
    ),
    json: jsonFlag,
  },
  ({ email, label, sponsored, vault, ask, change, expires, json }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      const now = yield* (yield* ClockService).now;
      const expiresAt = Option.getOrNull(expires);
      if (expiresAt !== null && expiresAt <= now)
        return yield* new KeyScopeInvalid({ detail: "--expires must be in the future" });
      const userId = yield* auth.ensureUser(email);
      const reachable = yield* userVaults(userId);
      const vaultIds =
        vault.length === 0
          ? null
          : [...new Set(yield* Effect.forEach(vault, (wanted) => chooseVault(reachable, wanted)))];
      if (sponsored) yield* auth.setSponsored(userId, true);
      const key = yield* auth.createApiKey(userId, label, {
        vaultIds,
        canAsk: ask,
        canChange: change,
        expiresAt,
      });
      yield* json ? printJson(key) : Console.log(key.raw_key);
      const names = new Map(reachable.map((vault) => [vault.id, vault.name]));
      yield* Console.error(
        `API key "${key.label}" for ${email} (${key.id}): ${scopeText(key, names, now)}. Shown only once.`,
      );
    }).pipe(Effect.provide(AdminLive)),
).pipe(
  Command.withDescription(
    "Create an API key for a user, creating the user if new; prints the key (or the key record with --json)",
  ),
);

const keysListCommand = Command.make(
  "list",
  { email: emailFlag, json: jsonFlag },
  ({ email, json }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      const userId = yield* existingUser(email);
      const keys = yield* auth.listApiKeys(userId);
      if (json) return yield* printJson(keys);
      const now = yield* (yield* ClockService).now;
      const names = new Map((yield* userVaults(userId)).map((vault) => [vault.id, vault.name]));
      for (const key of keys) {
        yield* Console.log(
          `${key.id}  ${key.revoked ? "revoked" : "active "}  ${day(key.created_at)}  ${key.label}`,
        );
        yield* Console.log(`    ${scopeText(key, names, now)}`);
      }
    }).pipe(Effect.provide(AdminLive)),
).pipe(
  Command.withDescription(
    "List a user's API keys: vaults, permissions, expiry and last use (--json for scripts)",
  ),
);

const keysRevokeCommand = Command.make(
  "revoke",
  {
    email: emailFlag,
    key: Argument.String("id").pipe(Argument.withSchema(Uuid), Argument.withDescription("Key id")),
  },
  ({ email, key }) =>
    Effect.gen(function* () {
      const auth = yield* AuthService;
      yield* auth.revokeApiKey(yield* existingUser(email), key);
      yield* Console.log(`Revoked ${key}.`);
    }).pipe(Effect.provide(AdminLive)),
).pipe(Command.withDescription("Revoke one of a user's API keys"));

const greatMinds = Command.make("great-minds").pipe(
  Command.withDescription("Run and administer a Great Minds server"),
  Command.withSubcommands([
    serveCommand,
    migrateCommand,
    initCommand,
    Command.make("users").pipe(
      Command.withDescription("Manage users"),
      Command.withSubcommands([
        usersCreateCommand,
        usersCodeCommand,
        usersListCommand,
        sponsorCommand(true),
        sponsorCommand(false),
        adminCommand(true),
        adminCommand(false),
      ]),
    ),
    Command.make("keys").pipe(
      Command.withDescription("Manage API keys"),
      Command.withSubcommands([keysCreateCommand, keysListCommand, keysRevokeCommand]),
    ),
  ]),
);

const program = Command.runWith(greatMinds, { version: manifest.version })(
  process.argv.slice(2),
).pipe(Effect.catchCause(reportFailure("great-minds")), Effect.provide(NodeServices.layer));

NodeRuntime.runMain(program, {
  disableErrorReporting: true,
  teardown: (exit, onExit) => onExit(Option.isSome(failedCause(exit)) ? 1 : 0),
});
