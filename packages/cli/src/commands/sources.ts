import {
  type PageParams,
  type Proposal,
  type ProposalOverview,
  ProposalStatus,
  ProposalUpdate,
  type UserSuggestion,
  Uuid,
} from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, FileSystem, Option, Record } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import {
  pageFlags,
  printPage,
  proposalFlags,
  type ReadOptions,
  sourceFlags,
  vaultConnection,
  vaultFlags,
} from "./shared.ts";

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
      const document = yield* connection.use(connection.api.documents.readSource({ params }));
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

export const sourcesCommands = [
  Command.make(
    "sources",
    {
      ...pageFlags,
      tags: Flag.String("tag").pipe(
        Flag.withDescription("Only sources with this tag (repeat for several)"),
        Flag.atLeast(0),
      ),
      author: Flag.String("author").pipe(
        Flag.withDescription("Part of the author's name"),
        Flag.optional,
      ),
      genre: Flag.String("genre").pipe(Flag.withDescription("The exact genre"), Flag.optional),
      from: Flag.String("from").pipe(
        Flag.withDescription("Published on or after: YYYY, YYYY-MM or YYYY-MM-DD"),
        Flag.optional,
      ),
      to: Flag.String("to").pipe(
        Flag.withDescription("Published on or before: YYYY, YYYY-MM or YYYY-MM-DD"),
        Flag.optional,
      ),
      fields: Flag.KeyValuePair("field").pipe(
        Flag.withDescription("One of the vault's own metadata fields, name=value (repeatable)"),
        Flag.optional,
      ),
      sort: Flag.Literals("sort", ["date", "date_desc", "title"]).pipe(
        Flag.withDescription("date (oldest first), date_desc or title"),
        Flag.withDefault("date" as const),
      ),
    },
    listSources,
  ).pipe(Command.withDescription("Filter the vault's sources by their metadata")),
  Command.make("source").pipe(
    Command.withDescription("Read or remove a vault source by id"),
    Command.withSubcommands([
      Command.make("read", sourceFlags, (input) => source({ ...input, action: "read" })).pipe(
        Command.withDescription("Read the source body"),
      ),
      Command.make("delete", sourceFlags, (input) => source({ ...input, action: "delete" })).pipe(
        Command.withDescription("Permanently delete a source (owner only); does not run an Update"),
      ),
      Command.make("request-deletion", sourceFlags, (input) =>
        source({ ...input, action: "request-deletion" }),
      ).pipe(Command.withDescription("Ask the owner to delete a source (editors only)")),
    ]),
  ),
  Command.make(
    "proposals",
    {
      ...pageFlags,
      status: Flag.Literals("status", ProposalStatus.literals).pipe(Flag.optional),
    },
    listProposals,
  ).pipe(Command.withDescription("List source proposals and their application status")),
  Command.make("proposal").pipe(
    Command.withDescription("Create, read or review a source proposal"),
    Command.withSubcommands([
      Command.make("read", proposalFlags, (input) => proposal({ ...input, action: "read" })),
      Command.make(
        "review",
        {
          ...proposalFlags,
          status: Argument.Literals("decision", ProposalUpdate.fields.status.literals),
        },
        (input) => proposal({ ...input, action: "review" }),
      ).pipe(
        Command.withDescription(
          "Approve or reject a proposal (owner only); application may still be pending",
        ),
      ),
      Command.make(
        "create",
        {
          ...vaultFlags,
          file: Argument.Path("file", { mustExist: true }),
          title: Flag.String("title").pipe(Flag.optional),
          author: Flag.String("author").pipe(Flag.optional),
          contentType: Flag.String("content-type").pipe(Flag.optional),
        },
        createProposal,
      ).pipe(
        Command.withDescription("Propose Markdown from a file; each call creates a new proposal"),
      ),
    ]),
  ),
  Command.make(
    "suggest",
    {
      ...vaultFlags,
      file: Argument.Path("file", { mustExist: true }),
      anchored_to: Flag.String("anchor").pipe(
        Flag.withDescription("Document path this suggestion concerns"),
        Flag.withDefault(""),
      ),
      anchored_section: Flag.String("passage").pipe(
        Flag.withDescription("Original passage to quote"),
        Flag.withDefault(""),
      ),
    },
    submitSuggestion,
  ).pipe(
    Command.withDescription(
      "Submit a note or correction; owners add it directly, editors propose it",
    ),
  ),
];
