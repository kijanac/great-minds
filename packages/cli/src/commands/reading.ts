import {
  type ChunkRangeQuery,
  type PageParams,
  SearchQuery,
  Uuid,
  Validation,
} from "@great-minds/domain";
import { printJson } from "@great-minds/domain/command-line";
import { Console, Effect, Option, Record } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { pageFlags, printPage, type ReadOptions, vaultConnection, vaultFlags } from "./shared.ts";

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

export const readingCommands = [
  Command.make(
    "search",
    {
      query: Argument.String("query").pipe(Argument.withSchema(SearchQuery.fields.q)),
      path: Flag.String("path").pipe(
        Flag.withDescription("Search only this document"),
        Flag.optional,
      ),
      ...vaultFlags,
    },
    search,
  ).pipe(Command.withDescription("Search sources and wiki articles for relevant passages")),
  Command.make(
    "articles",
    {
      ...pageFlags,
      contains: Flag.String("contains").pipe(
        Flag.withDescription("Text in the title or summary"),
        Flag.optional,
      ),
      tag: Flag.String("tag").pipe(Flag.withDescription("Article tag"), Flag.optional),
      run: Flag.String("run").pipe(
        Flag.withSchema(Uuid),
        Flag.withDescription("Articles written by this Update id"),
        Flag.optional,
      ),
      sort: Flag.Literals("sort", ["title", "linked", "recent"]).pipe(
        Flag.withDescription("Article order; recent cannot be combined with filters"),
        Flag.withDefault("title" as const),
      ),
    },
    listArticles,
  ).pipe(Command.withDescription("Browse wiki articles by title, tag or Update")),
  Command.make(
    "chunks",
    {
      path: Argument.String("path"),
      start: Flag.Int("start"),
      end: Flag.Int("end"),
      ...vaultFlags,
    },
    readChunks,
  ).pipe(Command.withDescription("Read an inclusive range of indexed document chunks (up to 100)")),
  Command.make("links", { path: Argument.String("path"), ...vaultFlags }, readLinks).pipe(
    Command.withDescription("Read an article's outgoing, incoming and related links"),
  ),
  Command.make(
    "read",
    {
      path: Argument.String("path").pipe(
        Argument.withDescription("Document path, e.g. wiki/liquidationism.md or raw/docs/…md"),
      ),
      ...vaultFlags,
    },
    readDocument,
  ).pipe(Command.withDescription("Print an article or source")),
];
