import { Effect, Schema } from "effect";

import { documentLabels, labelled } from "../labels.ts";
import { passageTarget } from "../passage-target.ts";
import { researchTool, type ToolResult } from "../tool.ts";

const pending = ({ path, query }: { readonly path: string; readonly query: string }) =>
  ({ type: "search", query, scope: "kb", path, title: null }) as const;

export const searchInDocumentTool = researchTool({
  name: "search_in_document",
  description:
    "Use when you HAVE a document `path` and want the passages of THAT document relevant to a query — hybrid search scoped to one document. ALWAYS prefer this over read_document + expand_context for any document large enough to return an outline: it finds the relevant passages instead of making you guess a range. Returns matching passages, each headed by its citation target `path#^pN`.",
  args: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description: "Path of the document to search within, as returned by another tool",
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
        return `### ${passageTarget(path, row.chunkIndex)}${heading}\n${row.body}`;
      });
      const labels = yield* documentLabels(env, context, [path]);
      return {
        content:
          `Found ${results.length} matching passages in ${path}. Cite a passage by its \`path#^pN\` target; read more around one with expand_context(path, start, end).\n${labelled(labels, path)}\n` +
          parts.join("\n\n"),
        source,
      } satisfies ToolResult;
    }),
});
