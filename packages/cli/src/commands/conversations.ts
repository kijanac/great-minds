import {
  type PageParams,
  PublicationPaper,
  SessionExportSelection,
  SessionId,
  Uuid,
} from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, FileSystem, Option, Record, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import {
  accountListFlags,
  type AccountListOptions,
  jsonFlag,
  pageFlags,
  printPage,
  type ReadOptions,
  sessionArgument,
  shortDate,
  signedInConnection,
  vaultConnection,
  vaultFlag,
  vaultFlags,
} from "./shared.ts";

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

export const conversationsCommands = [
  Command.make("conversations", accountListFlags, listConversations).pipe(
    Command.withDescription("List your conversations across every vault, newest first"),
  ),
  Command.make("conversation").pipe(
    Command.withDescription("Manage one of your conversations"),
    Command.withSubcommands([
      Command.make("delete", { session: sessionArgument, json: jsonFlag }, deleteConversation).pipe(
        Command.withDescription(
          "Permanently delete a conversation, its notes and any share links to it",
        ),
      ),
    ]),
  ),
  Command.make("sessions", pageFlags, listSessions).pipe(
    Command.withDescription("List recent sessions, newest first"),
  ),
  Command.make("session", { session: sessionArgument, ...vaultFlags }, readSession).pipe(
    Command.withDescription("Print a session as markdown"),
  ),
  Command.make(
    "promote-answer",
    {
      session: sessionArgument,
      exchange: Argument.String("exchange").pipe(Argument.withSchema(Uuid)),
      ...vaultFlags,
    },
    promoteAnswer,
  ).pipe(
    Command.withDescription("Add a saved answer to the vault, or propose it if you are an editor"),
  ),
  Command.make(
    "export",
    {
      session: sessionArgument,
      vault: vaultFlag,
      format: Flag.Literals("format", ["pdf", "markdown"]).pipe(Flag.withDefault("pdf" as const)),
      paper: Flag.Literals("paper", PublicationPaper.literals).pipe(
        Flag.withDescription("PDF paper size (default: a4; ignored for Markdown)"),
        Flag.withDefault("a4" as const),
      ),
      messages: Flag.String("messages").pipe(
        Flag.withSchema(Schema.fromJsonString(SessionExportSelection.fields.messages)),
        Flag.withDescription(
          "JSON array of {session_id, exchange_id, role}; omit for all messages. IDs: gm session <id> --json",
        ),
        Flag.optional,
      ),
      output: Flag.Path("output").pipe(
        Flag.withDescription("New file to save; existing files are never overwritten"),
      ),
      json: jsonFlag,
    },
    exportSession,
  ).pipe(
    Command.withDescription(
      "Save a conversation or selected messages as PDF or Markdown (default: PDF)",
    ),
  ),
];
