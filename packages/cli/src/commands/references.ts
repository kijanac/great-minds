import {
  type ReferenceCreate,
  type ReferenceIdParams,
  type ReferencePromote,
  type ReferenceUpdate,
} from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, Option, Record } from "effect";
import { Argument, Command } from "effect/cli";

import {
  accountListFlags,
  type AccountListOptions,
  idArgument,
  jsonFlag,
  printDocument,
  printPage,
  type ReadOptions,
  signedInConnection,
  vaultConnection,
  vaultFlags,
} from "./shared.ts";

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

export const referencesCommands = [
  Command.make("references", accountListFlags, listReferences).pipe(
    Command.withDescription("List your personal readings"),
  ),
  Command.make("reference").pipe(
    Command.withDescription("Save, read and manage personal Reading Room references"),
    Command.withSubcommands([
      Command.make("save", { url: Argument.String("url"), json: jsonFlag }, (input) =>
        reference({ ...input, action: "save" }),
      ).pipe(Command.withDescription("Save a public URL without adding it to a vault")),
      Command.make("read", { path: Argument.String("path"), json: jsonFlag }, (input) =>
        reference({ ...input, action: "read" }),
      ).pipe(Command.withDescription("Read a refs/ document")),
      Command.make(
        "rename",
        {
          reference_id: idArgument,
          title: Argument.String("title"),
          json: jsonFlag,
        },
        (input) => reference({ ...input, title: input.title || null, action: "rename" }),
      ).pipe(Command.withDescription("Change the title; an empty title clears it")),
      Command.make("delete", { reference_id: idArgument, json: jsonFlag }, (input) =>
        reference({ ...input, action: "delete" }),
      ).pipe(Command.withDescription("Permanently delete a personal reference")),
      Command.make(
        "promote",
        { path: Argument.String("path"), ...vaultFlags },
        promoteReference,
      ).pipe(Command.withDescription("Add a refs/ document to a vault and queue an Update")),
    ]),
  ),
];
