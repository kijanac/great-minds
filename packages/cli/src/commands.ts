import { hostname } from "node:os";
import { basename, join } from "node:path";

import {
  allVaults,
  errorMessage,
  fingerprint,
  manifestOf,
  uploadTarget,
  type UploadFile,
  followJob,
  followReply,
  newUuid,
  outcomeHeadline,
  plural,
  replyRequest,
  stoppedHeadline,
} from "@great-minds/client";
import {
  isUuid,
  uploadKind,
  Validation,
  type ChunkRangeQuery,
  type CreateReplyResponse,
  type IngestedDocument,
  type Proposal,
  type ProposalOverview,
  type ProposalStatus,
  type ProposalUpdate,
  type UserSuggestion,
  type RawSource,
  type ReferenceCreate,
  type ReferencePromote,
  type ReferenceUpdate,
  type ReferenceIdParams,
  type PageParams,
  type PipelineRunFilter,
  type JobProgressSnapshot,
  type PublicationPaper,
  type SessionExportSelection,
  type ReplySource,
  type RunOutcome,
  type SessionId,
  type Uuid,
  type Vault,
} from "@great-minds/domain";
import {
  Console,
  Deferred,
  Effect,
  FileSystem,
  Option,
  Record,
  Ref,
  Schema,
  Stdio,
  Stream,
} from "effect";
import * as Sse from "effect/encoding/Sse";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { CliFetch, connect, throughSocket, type Connection } from "./connection.ts";
import { Credentials, type SavedCredentials } from "./credentials.ts";
import {
  ApiCallFailed,
  KeyNotRevoked,
  McpRelayFailed,
  NothingToAdd,
  SignInNotRevoked,
  UploadsIncomplete,
  ReplyNotCompleted,
  RunStopped,
  StreamEnded,
  TokenNotApiKey,
  TokenRejected,
  VaultChoiceNeeded,
  VaultNameAmbiguous,
  VaultNotAccessible,
  VaultNotFound,
  VaultUseNeedsLogin,
} from "./errors.ts";
import { awaitDeviceApproval, revokeSignIn, startDeviceSignIn } from "./oauth.ts";

type ReadOptions = { readonly vault: Option.Option<string>; readonly json: boolean };

const printJson = (value: unknown) => Console.log(JSON.stringify(value, null, 2));
const printDocument = (document: IngestedDocument, json: boolean) =>
  json ? printJson(document) : Console.log(`${document.file_path}  ${document.id}`);

const printPage = <A>(
  page: {
    readonly items: readonly A[];
    readonly pagination: { readonly offset: number; readonly total: number };
  },
  json: boolean,
  empty: string,
  line: (item: A) => string,
) =>
  Effect.gen(function* () {
    if (json) return yield* printJson(page);
    const { offset, total } = page.pagination;
    if (page.items.length === 0)
      return yield* Console.log(total === 0 ? empty : `No items at this offset (${total} total).`);
    for (const item of page.items) yield* Console.log(line(item));
    const last = offset + page.items.length;
    if (last < total || offset > 0)
      yield* Console.error(
        `(${offset + 1}-${last} of ${total}${last < total ? `; --offset ${last} shows more` : ""})`,
      );
  });

const signedInConnection = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const signedIn = yield* credentials.signedIn;
  const connection = yield* connect(signedIn.apiUrl, signedIn.token, signedIn.socket);
  return { connection, signedIn };
});

const normalized = (value: string) => value.trim().toLowerCase();
const isVault = (vault: Vault, wanted: string) =>
  vault.id === normalized(wanted) || normalized(vault.name) === normalized(wanted);

const chooseVault = (connection: Connection, wanted: Option.Option<string>) =>
  Effect.gen(function* () {
    const id = Option.map(wanted, normalized);
    if (Option.isSome(wanted) && Option.isSome(id) && isUuid(id.value)) {
      const vaultId = id.value;
      const vault = yield* connection
        .use(connection.api.vaults.getVault({ params: { vault_id: vaultId } }))
        .pipe(
          Effect.catchTags({
            Forbidden: () => Effect.fail(new VaultNotAccessible({ vault: wanted.value })),
            NotFound: () => Effect.fail(new VaultNotAccessible({ vault: wanted.value })),
          }),
        );
      return vault.id;
    }
    const { items } = yield* connection.use(allVaults(connection.api));
    if (Option.isNone(wanted)) {
      const [only, ...rest] = items;
      if (only !== undefined && rest.length === 0) return only.id;
      return yield* new VaultChoiceNeeded({ count: items.length });
    }
    const [match, ...others] = items.filter((vault) => isVault(vault, wanted.value));
    if (match !== undefined && others.length === 0) return match.id;
    return yield* match === undefined
      ? new VaultNotFound({ vault: wanted.value })
      : new VaultNameAmbiguous({ vault: wanted.value, count: others.length + 1 });
  });

const vaultConnection = (flag: Option.Option<string>) =>
  Effect.gen(function* () {
    const { connection, signedIn } = yield* signedInConnection;
    const vaultId = yield* chooseVault(
      connection,
      Option.orElse(flag, () => signedIn.vault),
    );
    return { connection, vaultId };
  });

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

const lastSnapshot = <A, E, R>(snapshots: Stream.Stream<A, E, R>, what: "answer" | "run") =>
  Stream.runLast(snapshots).pipe(
    Effect.flatMap((last) =>
      Option.isSome(last) ? Effect.succeed(last.value) : Effect.fail(new StreamEnded({ what })),
    ),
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

const RpcMessage = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.optional(Schema.String),
  result: Schema.optional(Schema.Struct({ protocolVersion: Schema.optional(Schema.String) })),
});
const decodeRpc = Schema.decodeUnknownOption(Schema.fromJsonString(RpcMessage));
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

type McpSession = { readonly id: string | null; readonly version: string | null };

export const mcp = () =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const signedIn = yield* credentials.signedIn;
    const fetch = throughSocket(yield* CliFetch, signedIn.socket);
    const stdio = yield* Stdio.Stdio;
    const endpoint = `${signedIn.apiUrl.replace(/\/$/, "")}/mcp`;
    const session = yield* Ref.make<McpSession>({ id: null, version: null });

    const headers = (state: McpSession) =>
      signedIn.token.pipe(
        Effect.mapError((error) => new McpRelayFailed({ detail: error.message })),
        Effect.map((token) => ({
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(state.id === null ? {} : { "mcp-session-id": state.id }),
          ...(state.version === null ? {} : { "mcp-protocol-version": state.version }),
        })),
      );

    const emit = (text: string) =>
      Effect.gen(function* () {
        const parsed = decodeJson(text);
        if (Option.isNone(parsed))
          return yield* Console.error(`gm mcp: ignored a malformed message`);
        const version = Option.flatMap(decodeRpc(text), (message) =>
          Option.fromNullishOr(message.result?.protocolVersion),
        );
        if (Option.isSome(version))
          yield* Ref.update(session, (state) => ({ ...state, version: version.value }));
        yield* Console.log(JSON.stringify(parsed.value));
      });

    const text = (response: Response) =>
      Effect.tryPromise({
        try: () => response.text(),
        catch: (cause) => new McpRelayFailed({ detail: errorMessage(cause) }),
      });

    const send = (init: RequestInit) =>
      Effect.tryPromise({
        try: (signal) => fetch(endpoint, { ...init, signal }),
        catch: (cause) =>
          new McpRelayFailed({ detail: `cannot reach ${endpoint}: ${errorMessage(cause)}` }),
      });

    const relayed = (response: Response) =>
      Effect.gen(function* () {
        const body = response.body;
        if (!response.headers.get("content-type")?.includes("text/event-stream") || body === null) {
          const received = yield* text(response);
          return received.trim() === "" ? undefined : yield* emit(received);
        }
        yield* Stream.fromReadableStream({
          evaluate: () => body,
          onError: (cause) => new McpRelayFailed({ detail: errorMessage(cause) }),
        }).pipe(
          Stream.decodeText(),
          Stream.pipeThroughChannel(Sse.decode()),
          Stream.filter((event) => event.event === "message" && event.data !== ""),
          Stream.runForEach((event) => emit(event.data)),
          Effect.catchTags({
            SseError: (error) => Effect.fail(new McpRelayFailed({ detail: error.message })),
            Retry: () => Effect.fail(new McpRelayFailed({ detail: "the server asked to retry" })),
          }),
        );
      });

    const relay = (line: string) =>
      Effect.gen(function* () {
        const response = yield* send({
          method: "POST",
          headers: yield* headers(yield* Ref.get(session)),
          body: line,
        });
        const sessionId = response.headers.get("mcp-session-id");
        if (sessionId !== null)
          yield* Ref.update(session, (state) => ({ ...state, id: sessionId }));
        if (response.status === 202) return;
        if (!response.ok) {
          const received = yield* text(response);
          return yield* new McpRelayFailed({
            detail:
              response.status === 401
                ? `${endpoint} refused the credentials: run gm login, or check GM_API_KEY`
                : `${endpoint} answered ${response.status}${received === "" ? "" : `: ${received}`}`,
          });
        }
        yield* relayed(response);
      }).pipe(
        Effect.catchTag("McpRelayFailed", (error) =>
          Option.match(
            Option.flatMap(decodeRpc(line), (message) =>
              message.method === undefined ? Option.none() : Option.fromNullishOr(message.id),
            ),
            {
              onNone: () => Console.error(`gm mcp: ${error.message}`),
              onSome: (id) =>
                Console.log(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id,
                    error: { code: -32603, message: error.message },
                  }),
                ),
            },
          ),
        ),
      );

    const opened = yield* Deferred.make<void>();
    yield* stdio.stdin.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter((line) => line.trim() !== ""),
      Stream.zipWithIndex,
      Stream.mapEffect(
        ([line, index]) =>
          index === 0
            ? Effect.ensuring(relay(line), Deferred.succeed(opened, undefined))
            : Effect.andThen(Deferred.await(opened), relay(line)),
        { concurrency: "unbounded" },
      ),
      Stream.runDrain,
      Effect.orDie,
    );
    const { id } = yield* Ref.get(session);
    if (id !== null)
      yield* Effect.ignore(
        Effect.flatMap(headers(yield* Ref.get(session)), (sent) =>
          send({ method: "DELETE", headers: sent }),
        ),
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
  }).pipe(Effect.catch(() => Effect.succeed(false)));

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
      Option.isSome(signedIn.vault) && isVault(vault, signedIn.vault.value);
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

const describeStep = (source: ReplySource) => {
  switch (source.type) {
    case "search":
      return source.scope === "web"
        ? `searching the web for "${source.label}"`
        : `searching for "${source.label}"`;
    case "query":
      return `filtering sources: ${source.label}`;
    case "links":
      return `following links from ${source.title ?? source.label}`;
    case "article":
    case "raw":
      return `reading ${source.title ?? source.label}`;
  }
};

const followAnswer = (
  connection: Connection,
  vaultId: Uuid,
  created: CreateReplyResponse,
  json: boolean,
) =>
  Effect.gen(function* () {
    yield* Console.error(
      `reply ${created.reply_id}  (stop: gm reply stop ${created.reply_id} --vault ${vaultId})`,
    );
    yield* Console.error(
      `session ${created.session_id}  (follow up: gm ask --vault ${vaultId} --session ${created.session_id} "…")`,
    );
    const shown = new Set<string>();
    const reply = yield* lastSnapshot(
      connection.follow(followReply(connection.api, vaultId, created.reply_id)).pipe(
        Stream.tap((snapshot) =>
          Effect.forEach(
            snapshot.sources,
            (source) => {
              const key = `${source.type}\u0000${source.label}`;
              if (source.pending === true || shown.has(key)) return Effect.void;
              shown.add(key);
              return Console.error(`  ${describeStep(source)}`);
            },
            { discard: true },
          ),
        ),
      ),
      "answer",
    );
    if (json) yield* printJson(reply);
    if (reply.status !== "completed")
      return yield* new ReplyNotCompleted({ status: reply.status, error: reply.error });
    if (!json) {
      yield* Console.log(reply.answer.trim());
      const cited = reply.citations;
      if (cited.length > 0) {
        yield* Console.log("");
        yield* Console.log("Sources:");
        for (const citation of cited)
          yield* Console.log(`  [${citation.n}] ${citation.label}  ${citation.path}`);
      }
    }
  });

export const ask = (
  input: ReadOptions & { readonly question: string; readonly session: Option.Option<SessionId> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const created = yield* connection.use(
      connection.api.replies.createReply({
        params: { vault_id: vaultId },
        payload: replyRequest({
          question: input.question,
          exchangeId: newUuid(),
          originScope: "vault",
          conversation: Option.isSome(input.session)
            ? { kind: "existing", id: input.session.value }
            : { kind: "new", idempotencyKey: newUuid() },
        }),
      }),
    );
    yield* followAnswer(connection, vaultId, created, input.json);
  });

export const stopReply = (input: ReadOptions & { readonly reply: Uuid }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    yield* connection.use(
      connection.api.replies.stopReply({ params: { vault_id: vaultId, reply_id: input.reply } }),
    );
    yield* input.json
      ? printJson({ reply_id: input.reply })
      : Console.log(`Stop requested for ${input.reply}.`);
  });

export const retryReply = (
  input: ReadOptions & { readonly reply: Uuid; readonly replyId: Option.Option<Uuid> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const replyId = Option.getOrElse(input.replyId, newUuid);
    yield* Console.error(
      `Retry request ${replyId} (reuse --reply-id ${replyId} if its response is lost)`,
    );
    const created = yield* connection.use(
      connection.api.replies.retryReply({
        params: { vault_id: vaultId, reply_id: input.reply },
        payload: { reply_id: replyId },
      }),
    );
    yield* followAnswer(connection, vaultId, created, input.json);
  });

export const promoteAnswer = (
  input: ReadOptions & { readonly session: SessionId; readonly exchange: Uuid },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const result = yield* connection.use(
      connection.api.sessions.promoteSessionExchange({
        params: { vault_id: vaultId, session_id: input.session, exchange_id: input.exchange },
      }),
    );
    yield* input.json
      ? printJson(result)
      : Console.log(`${result.mode}  ${result.path}  ${result.document_id ?? result.proposal_id}`);
  });

const outcomeLines = (outcome: RunOutcome) => {
  const lines = [`${outcomeHeadline(outcome)}.`];
  if (outcome.sources > 0) lines.push(`From ${plural(outcome.sources, "new or edited source")}.`);
  const groups: readonly (readonly [string, readonly string[]])[] = [
    ["New", outcome.added.map((article) => article.title)],
    ["Updated", outcome.changed.map((article) => article.title)],
    [
      "Removed",
      outcome.removed.map((article) =>
        article.merged_into === undefined
          ? article.title
          : `${article.title}  (merged into ${article.merged_into.title})`,
      ),
    ],
  ];
  for (const [label, entries] of groups)
    if (entries.length > 0) lines.push("", `${label}:`, ...entries.map((entry) => `  ${entry}`));
  return lines;
};

const followRun = (connection: Connection, vaultId: Uuid, jobId: Uuid, json: boolean) =>
  Effect.gen(function* () {
    const stageStatus = new Map<string, string>();
    const run: JobProgressSnapshot = yield* lastSnapshot(
      connection.follow(followJob(connection.api, vaultId, jobId)).pipe(
        Stream.tap((snapshot) =>
          Effect.forEach(
            snapshot.track,
            (stage) => {
              if (stageStatus.get(stage.key) === stage.status || stage.status === "pending")
                return Effect.void;
              stageStatus.set(stage.key, stage.status);
              const mark =
                stage.status === "completed" ? "✓" : stage.status === "failed" ? "✗" : "…";
              return stage.status === "skipped"
                ? Effect.void
                : Console.error(`${mark} ${stage.title}`);
            },
            { discard: true },
          ),
        ),
      ),
      "run",
    );
    if (json) yield* printJson(run);
    if (run.job_status === "cancelled")
      return yield* new RunStopped({ headline: stoppedHeadline("cancelled", null), error: null });
    if (run.job_status === "failed" || run.phase_status === "failed") {
      const stopped = run.track.find((stage) => stage.status === "failed");
      return yield* new RunStopped({
        headline: stoppedHeadline("failed", stopped?.title ?? null),
        error: run.error ?? null,
      });
    }
    if (run.job_status !== "completed") return yield* new StreamEnded({ what: "run" });
    if (!json) {
      for (const line of run.outcome === null ? ["Update finished."] : outcomeLines(run.outcome))
        yield* Console.log(line);
      for (const warning of run.warnings) {
        yield* Console.error(`Left out: ${warning.count} ${warning.message}`);
        for (const item of warning.items) yield* Console.error(`  ${item}`);
      }
    }
  });

export const update = (input: { readonly vault: Option.Option<string>; readonly json: boolean }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const job = yield* connection.use(
      connection.api.compile.requestCompile({
        params: { vault_id: vaultId },
        payload: { job_id: newUuid() },
      }),
    );
    yield* Console.error(`Update ${job.id} (gm run ${job.id} to follow it again)`);
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const followExistingRun = (
  input: ReadOptions & { readonly run: Uuid; readonly once: boolean },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    if (input.once) {
      const job = yield* connection.use(
        connection.api.jobs.getJob({ params: { vault_id: vaultId, job_id: input.run } }),
      );
      return yield* input.json
        ? printJson(job)
        : Console.log(
            `${job.id}  ${job.status}  ${job.current_phase}${job.error === null ? "" : `: ${job.error}`}`,
          );
    }
    yield* followRun(connection, vaultId, input.run, input.json);
  });

export const cancelRun = (input: ReadOptions & { readonly run: Uuid }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    yield* connection.use(
      connection.api.compile.cancelCompile({ params: { vault_id: vaultId, run_id: input.run } }),
    );
    yield* input.json ? printJson({}) : Console.log(`Cancellation requested for ${input.run}.`);
  });

export const retryRun = (
  input: ReadOptions & { readonly run: Uuid; readonly jobId: Option.Option<Uuid> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const jobId = Option.getOrElse(input.jobId, newUuid);
    yield* Console.error(
      `Retry request ${jobId} (reuse --job-id ${jobId} if its response is lost)`,
    );
    const job = yield* connection.use(
      connection.api.jobs.retryUrlJob({
        params: { vault_id: vaultId, job_id: input.run },
        payload: { job_id: jobId },
      }),
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const listRuns = (
  input: ReadOptions & PageParams & { readonly status: Option.Option<PipelineRunFilter> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const page = yield* connection.use(
      connection.api.jobs.listJobs({
        params: { vault_id: vaultId },
        query: {
          limit: input.limit,
          offset: input.offset,
          ...Record.getSomes({ status: input.status }),
        },
      }),
    );
    yield* printPage(
      page,
      input.json,
      "No runs yet.",
      (run) => `${run.id}  ${run.status.padEnd(9)}  ${shortDate(run.created_at)}  ${run.trigger}`,
    );
  });

const UPLOAD_CONCURRENCY = 4;

const isHidden = (path: string) => path.split(/[\\/]/).some((part) => part.startsWith("."));

const filesUnder = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "Directory") return [path];
    const entries = yield* fs.readDirectory(path, { recursive: true });
    const files = yield* Effect.forEach(
      entries.filter((entry) => !isHidden(entry)).map((entry) => join(path, entry)),
      (entry) => Effect.map(fs.stat(entry), (stat) => (stat.type === "File" ? [entry] : [])),
    );
    return files.flat().sort();
  });

const readUpload = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const bytes = yield* fs.readFile(path);
    const content = new Blob([new Uint8Array(bytes)]);
    const hash = yield* Effect.promise(() => fingerprint(content));
    return { path, name: basename(path), content, hash, mimetype: "" };
  });

export const add = (input: {
  readonly paths: readonly string[];
  readonly vault: Option.Option<string>;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const found = (yield* Effect.forEach(input.paths, filesUnder)).flat();
    const supported = found.filter((path) => uploadKind(basename(path), "") !== null);
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const read = yield* Effect.forEach(supported, readUpload, { concurrency: UPLOAD_CONCURRENCY });
    const { existing } = yield* connection.use(
      connection.api.ingest.checkFileIngestDupes({
        params: { vault_id: vaultId },
        payload: { client_hashes: [...new Set(read.map((file) => file.hash))] },
      }),
    );
    const known = new Set<string>(existing);
    const files: (UploadFile & { readonly path: string })[] = [];
    for (const file of read) {
      if (known.has(file.hash)) continue;
      known.add(file.hash);
      files.push(file);
    }
    const skipped = found.length - files.length;
    if (files.length === 0) return yield* new NothingToAdd({ skipped: found.length });
    if (skipped > 0)
      yield* Console.error(
        `Skipping ${plural(skipped, "file")}: already in the vault, repeated or unsupported.`,
      );
    const batch = yield* connection.use(
      connection.api.ingest.createFileIngest({
        params: { vault_id: vaultId },
        payload: { batch_id: newUuid(), files: manifestOf(files) },
      }),
    );
    const byHash = new Map(files.map((file) => [file.hash, file]));
    const failed = yield* Effect.forEach(
      batch.targets,
      (target) => {
        const file = byHash.get(target.hash);
        if (file === undefined) return Effect.succeed([]);
        return uploadTarget(connection, batch, target, file).pipe(
          Effect.andThen(Console.error(`  uploaded ${file.path}`)),
          Effect.as([]),
          Effect.catch((error) => Effect.succeed([`${file.path}: ${errorMessage(error)}`])),
        );
      },
      { concurrency: UPLOAD_CONCURRENCY },
    );
    const failures = failed.flat();
    if (failures.length > 0)
      return yield* new UploadsIncomplete({ failed: failures, total: files.length });
    const job = yield* connection.use(
      connection.api.ingest.commitFileIngest({
        params: { vault_id: batch.vault_id, batch_id: batch.id },
      }),
    );
    yield* Console.error(
      `Added ${plural(files.length, "file")}; run ${job.id} (gm run ${job.id} to follow it again)`,
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const addUrl = (
  input: ReadOptions & {
    readonly url: string;
    readonly jobId: Option.Option<Uuid>;
    readonly origin: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const jobId = Option.getOrElse(input.jobId, newUuid);
    yield* Console.error(
      `Import request ${jobId} (reuse --job-id ${jobId} if its response is lost)`,
    );
    const job = yield* connection.use(
      connection.api.jobs.startUrlJob({
        params: { vault_id: vaultId },
        payload: {
          job_id: jobId,
          url: input.url,
          ...Record.getSomes({ origin: input.origin }),
        },
      }),
    );
    yield* followRun(connection, vaultId, job.id, input.json);
  });

export const ingestText = (
  input: ReadOptions & {
    readonly file: string;
    readonly dest: RawSource["dest"];
    readonly origin: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const fs = yield* FileSystem.FileSystem;
    const document = yield* connection.use(
      connection.api.ingest.ingestRaw({
        params: { vault_id: vaultId },
        payload: {
          content: yield* fs.readFileString(input.file),
          dest: input.dest,
          ...Record.getSomes({ origin: input.origin }),
        },
      }),
    );
    yield* printDocument(document, input.json);
  });

type AccountListOptions = PageParams & {
  readonly search: Option.Option<string>;
  readonly json: boolean;
};

export const listReferences = (input: AccountListOptions) =>
  Effect.gen(function* () {
    const { connection } = yield* signedInConnection;
    const page = yield* connection.use(
      connection.api.refs.listReferences({
        query: {
          limit: input.limit,
          offset: input.offset,
          ...Record.getSomes({ search: input.search }),
        },
      }),
    );
    yield* printPage(
      page,
      input.json,
      Option.isSome(input.search) ? "No readings match." : "No personal references yet.",
      (ref) => `${ref.id}  ${ref.file_path}  ${ref.title ?? ""}`,
    );
  });

export const reference = (
  input: { readonly json: boolean } & (
    | ({ readonly action: "save" } & ReferenceCreate)
    | ({ readonly action: "read" } & ReferencePromote)
    | ({ readonly action: "rename" } & ReferenceIdParams & ReferenceUpdate)
    | ({ readonly action: "delete" } & ReferenceIdParams)
  ),
) =>
  Effect.gen(function* () {
    const { connection } = yield* signedInConnection;
    if (input.action === "delete") {
      yield* connection.use(
        connection.api.refs.deleteReference({ params: { reference_id: input.reference_id } }),
      );
      return yield* input.json
        ? printJson({})
        : Console.log(`Deleted reference ${input.reference_id}.`);
    }
    if (input.action === "read") {
      const document = yield* connection.use(
        connection.api.refs.resolveReference({ query: { path: input.path } }),
      );
      return yield* input.json ? printJson(document) : Console.log(document.body);
    }
    const document = yield* connection.use(
      input.action === "save"
        ? connection.api.refs.createReference({ payload: { url: input.url } })
        : connection.api.refs.updateReference({
            params: { reference_id: input.reference_id },
            payload: { title: input.title },
          }),
    );
    yield* printDocument(document, input.json);
  });

export const promoteReference = (input: ReadOptions & ReferencePromote) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const document = yield* connection.use(
      connection.api.ingest.promoteReference({
        params: { vault_id: vaultId },
        payload: { path: input.path },
      }),
    );
    yield* printDocument(document, input.json);
  });

const proposalLine = (value: ProposalOverview) =>
  `${value.id}  ${value.status}${value.application === null ? "" : ` / ${value.application}`}  ${value.title ?? ""}`;
const printProposal = (value: Proposal, json: boolean) =>
  json ? printJson(value) : Console.log(proposalLine(value));

export const source = (
  input: ReadOptions & {
    readonly source_id: Uuid;
    readonly action: "read" | "delete" | "request-deletion";
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const params = { vault_id: vaultId, source_id: input.source_id };
    if (input.action === "delete") {
      yield* connection.use(connection.api.sources.deleteSource({ params }));
      return yield* input.json ? printJson({}) : Console.log(`Deleted source ${input.source_id}.`);
    }
    if (input.action === "read") {
      const document = yield* connection.use(connection.api.sources.readSource({ params }));
      return yield* input.json ? printJson(document) : Console.log(document.body);
    }
    const requested = yield* connection.use(
      connection.api.sources.requestSourceDeletion({ params }),
    );
    yield* printProposal(requested, input.json);
  });

export const listProposals = (
  input: ReadOptions & PageParams & { readonly status: Option.Option<ProposalStatus> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const page = yield* connection.use(
      connection.api.proposals.listProposals({
        params: { vault_id: vaultId },
        query: {
          limit: input.limit,
          offset: input.offset,
          ...Record.getSomes({ status: input.status }),
        },
      }),
    );
    yield* printPage(page, input.json, "No proposals match.", proposalLine);
  });

export const proposal = (
  input: ReadOptions & { readonly proposal_id: Uuid } & (
      | { readonly action: "read" }
      | { readonly action: "review"; readonly status: ProposalUpdate["status"] }
    ),
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const params = { vault_id: vaultId, proposal_id: input.proposal_id };
    const result = yield* connection.use(
      input.action === "read"
        ? connection.api.proposals.getProposal({ params })
        : connection.api.proposals.reviewProposal({ params, payload: { status: input.status } }),
    );
    yield* printProposal(result, input.json);
  });

export const createProposal = (
  input: ReadOptions & {
    readonly file: string;
    readonly title: Option.Option<string>;
    readonly author: Option.Option<string>;
    readonly contentType: Option.Option<string>;
  },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const fs = yield* FileSystem.FileSystem;
    const result = yield* connection.use(
      connection.api.proposals.createProposal({
        params: { vault_id: vaultId },
        payload: {
          content: yield* fs.readFileString(input.file),
          ...Record.getSomes({
            title: input.title,
            author: input.author,
            content_type: input.contentType,
          }),
        },
      }),
    );
    yield* printProposal(result, input.json);
  });

export const submitSuggestion = (
  input: ReadOptions & Omit<UserSuggestion, "body"> & { readonly file: string },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const fs = yield* FileSystem.FileSystem;
    const result = yield* connection.use(
      connection.api.ingest.ingestUserSuggestion({
        params: { vault_id: vaultId },
        payload: {
          body: yield* fs.readFileString(input.file),
          anchored_to: input.anchored_to,
          anchored_section: input.anchored_section,
        },
      }),
    );
    yield* input.json
      ? printJson(result)
      : Console.log(`${result.mode}: ${result.file_path}  ${result.id}`);
  });

const shortDate = (date: Date) => date.toISOString().slice(0, 16).replace("T", " ");

export const listSources = (input: {
  readonly vault: Option.Option<string>;
  readonly tags: ReadonlyArray<string>;
  readonly author: Option.Option<string>;
  readonly genre: Option.Option<string>;
  readonly from: Option.Option<string>;
  readonly to: Option.Option<string>;
  readonly fields: Option.Option<Record<string, string>>;
  readonly sort: "date" | "date_desc" | "title";
  readonly limit: number;
  readonly offset: number;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const page = yield* connection.use(
      connection.api.sources.querySources({
        params: { vault_id: vaultId },
        payload: {
          ...(input.tags.length === 0 ? {} : { tags: input.tags }),
          ...Record.getSomes({
            author: input.author,
            genre: input.genre,
            date_from: input.from,
            date_to: input.to,
          }),
          ...Record.getSomes({ fields: input.fields }),
          sort: input.sort,
          limit: input.limit,
          offset: input.offset,
        },
      }),
    );
    yield* printPage(page, input.json, "No sources match.", (source) => {
      const by = source.author === null ? "" : `  ${source.author}`;
      const date = source.published_date === null ? "" : `  ${source.published_date}`;
      return `${source.file_path}  ${source.title ?? ""}${by}${date}`;
    });
  });

export const listConversations = (input: AccountListOptions) =>
  Effect.gen(function* () {
    const { connection } = yield* signedInConnection;
    const page = yield* connection.use(
      connection.api.sessions.listAccountConversations({
        query: {
          limit: input.limit,
          offset: input.offset,
          ...Record.getSomes({ search: input.search }),
        },
      }),
    );
    yield* printPage(
      page,
      input.json,
      Option.isSome(input.search) ? "No conversations match." : "No conversations yet.",
      (conversation) =>
        `${conversation.id}  ${shortDate(conversation.updated_at)}  ${conversation.vault_name ?? conversation.vault_id}  ${conversation.query}`,
    );
  });

export const deleteConversation = (input: {
  readonly session: SessionId;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const { connection } = yield* signedInConnection;
    yield* connection.use(
      connection.api.sessions.deleteConversation({ params: { session_id: input.session } }),
    );
    yield* input.json ? printJson({}) : Console.log(`Deleted conversation ${input.session}.`);
  });

export const listSessions = (input: ReadOptions & PageParams) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const page = yield* connection.use(
      connection.api.sessions.listSessions({
        params: { vault_id: vaultId },
        query: { limit: input.limit, offset: input.offset },
      }),
    );
    yield* printPage(
      page,
      input.json,
      "No sessions yet.",
      (session) => `${session.id}  ${shortDate(session.updated_at)}  ${session.query}`,
    );
  });

export const readSession = (input: {
  readonly session: SessionId;
  readonly vault: Option.Option<string>;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const params = { vault_id: vaultId, session_id: input.session };
    if (input.json)
      return yield* printJson(
        yield* connection.use(connection.api.sessions.readSession({ params })),
      );
    const markdown = yield* connection.use(
      connection.api.sessions.exportSession({ params, payload: { format: "markdown" } }),
    );
    yield* Console.log(typeof markdown === "string" ? markdown : "");
  });

export const exportSession = (input: {
  readonly session: SessionId;
  readonly vault: Option.Option<string>;
  readonly format: "pdf" | "markdown";
  readonly paper: PublicationPaper;
  readonly messages: Option.Option<SessionExportSelection["messages"]>;
  readonly output: string;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const params = { vault_id: vaultId, session_id: input.session };
    const file = yield* connection.use(
      connection.api.sessions.exportSession({
        params,
        payload: {
          ...(Option.isSome(input.messages) ? { messages: input.messages.value } : {}),
          format: input.format,
          paper: input.paper,
        },
      }),
    );
    yield* fs.writeFile(
      input.output,
      typeof file === "string" ? new TextEncoder().encode(file) : file,
      { flag: "wx", mode: 0o600 },
    );
    if (input.json) return yield* printJson({ path: input.output, format: input.format });
    yield* Console.log(`Saved ${input.format === "pdf" ? "PDF" : "Markdown"} to ${input.output}`);
  });

export const search = (
  input: ReadOptions & { readonly query: string; readonly path: Option.Option<string> },
) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const hits = yield* connection.use(
      connection.api.documents.searchVault({
        params: { vault_id: vaultId },
        query: {
          q: input.query,
          ...Record.getSomes({ path: input.path }),
        },
      }),
    );
    if (input.json) return yield* printJson(hits);
    if (hits.length === 0) return yield* Console.log("No matching passages.");
    for (const hit of hits)
      yield* Console.log(`${hit.path} [chunk ${hit.chunk_index}]  ${hit.heading}\n${hit.text}\n`);
  });

export const listArticles = (
  input: ReadOptions &
    PageParams & {
      readonly contains: Option.Option<string>;
      readonly tag: Option.Option<string>;
      readonly run: Option.Option<Uuid>;
      readonly sort: "title" | "linked" | "recent";
    },
) =>
  Effect.gen(function* () {
    if (input.sort === "recent" && [input.contains, input.tag, input.run].some(Option.isSome))
      return yield* new Validation({
        detail: "Recent article order cannot be combined with filters.",
      });
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const params = { vault_id: vaultId };
    const query = { limit: input.limit, offset: input.offset };
    const page = yield* connection.use(
      input.sort === "recent"
        ? connection.api.wiki.listRecentWikiArticles({ params, query })
        : connection.api.wiki.listWikiArticles({
            params,
            query: {
              ...query,
              sort: input.sort,
              ...Record.getSomes({ contains: input.contains, tag: input.tag }),
              ...Record.getSomes({ run: input.run }),
            },
          }),
    );
    yield* printPage(
      page,
      input.json,
      "No articles match.",
      (article) => `${article.file_path}  ${article.title}`,
    );
  });

export const readChunks = (input: ReadOptions & ChunkRangeQuery) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const chunks = yield* connection.use(
      connection.api.documents.readChunks({
        params: { vault_id: vaultId },
        query: { path: input.path, start: input.start, end: input.end },
      }),
    );
    if (input.json) return yield* printJson(chunks);
    if (chunks.length === 0) return yield* Console.log("No chunks in this range.");
    for (const chunk of chunks)
      yield* Console.log(
        `${chunk.path} [chunk ${chunk.chunk_index}]  ${chunk.heading}\n${chunk.body}\n`,
      );
  });

export const readLinks = (input: ReadOptions & { readonly path: string }) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const links = yield* connection.use(
      connection.api.documents.readLinks({
        params: { vault_id: vaultId },
        query: { path: input.path },
      }),
    );
    if (input.json) return yield* printJson(links);
    for (const [kind, articles] of Object.entries(links)) {
      yield* Console.log(`${kind}:`);
      if (articles.length === 0) yield* Console.log("  None");
      for (const article of articles)
        yield* Console.log(`  ${article.file_path}  ${article.title}`);
    }
  });

export const readDocument = (input: {
  readonly path: string;
  readonly vault: Option.Option<string>;
  readonly json: boolean;
}) =>
  Effect.gen(function* () {
    const { connection, vaultId } = yield* vaultConnection(input.vault);
    const document = yield* connection.use(
      connection.api.documents.resolveDocument({
        params: { vault_id: vaultId },
        query: { path: input.path },
      }),
    );
    if (input.json) return yield* printJson(document);
    if (document.archived)
      yield* Console.error(
        document.superseded_by === null
          ? "This article is archived."
          : `This article is archived; see ${document.superseded_by}.`,
      );
    yield* Console.log(document.body);
  });

export const callApi = (input: {
  readonly method: string;
  readonly path: string;
  readonly data: Option.Option<string>;
}) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const signedIn = yield* credentials.signedIn;
    const fetch = throughSocket(yield* CliFetch, signedIn.socket);
    const url = `${signedIn.apiUrl.replace(/\/$/, "")}/${input.path.replace(/^\//, "")}`;
    const token = yield* signedIn.token;
    const response = yield* Effect.promise((signal) =>
      fetch(url, {
        method: input.method.toUpperCase(),
        headers: {
          ...(token === null ? {} : { authorization: `Bearer ${token}` }),
          ...(Option.isSome(input.data) ? { "content-type": "application/json" } : {}),
        },
        ...(Option.isSome(input.data) ? { body: input.data.value } : {}),
        signal,
      }),
    );
    const body = yield* Effect.promise(() => response.text());
    if (!response.ok) return yield* new ApiCallFailed({ status: response.status, body });
    if (body !== "") yield* Console.log(body);
  });
