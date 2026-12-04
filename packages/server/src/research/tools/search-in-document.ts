import { Effect, Schema } from "effect";

import { researchTool, type ToolResult } from "../tool.ts";

const pending = ({ path, query }: { readonly path: string; readonly query: string }) =>
  ({ type: "search", query, scope: "kb", path, title: null }) as const;

export const searchInDocumentTool = researchTool({
  name: "search_in_document",
  description:
    "Use when you HAVE a document `path` and want the passages of THAT document relevant to a query — hybrid search scoped to one document. ALWAYS prefer this over read_document + expand_context for any document large enough to return an outline: it finds the relevant chunks instead of making you guess a range. Returns matching chunks with indexes for expand_context(path, start, end).",
  args: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description:
        "Document path to search within, e.g. raw/texts/lenin/works/1916/imperialism/03.md",
    }),
    query: Schema.NonEmptyString.annotate({ description: "Search term or phrase" }),
  }),
  pending,
  run: (env, context, { path, query }) =>
    Effect.gen(function* () {
      const results = yield* env.search.passages(context, query, path);
      const source = yield* env.sources.resolve(context.vaultId, pending({ path, query }), {
        results: results.length,
        hits: yield* env.sources.hits(context.vaultId, results),
      });
      if (results.length === 0) {
        return {
          content: `No passages in ${path} match '${query}'. Check the path (from list_articles or a search_content hit), or use search_content to search the whole knowledge base.`,
          source,
        } satisfies ToolResult;
      }
      const parts = results.map((row) => {
        const heading = row.heading.length > 0 ? ` — ${row.heading}` : "";
        return `[chunk ${row.chunkIndex}]${heading}\n${row.body}`;
      });
      return {
        content:
          `Found ${results.length} matching passages in ${path}. Read more around any with expand_context(path, start, end).\n\n` +
          parts.join("\n\n"),
        source,
      } satisfies ToolResult;
    }),
});
