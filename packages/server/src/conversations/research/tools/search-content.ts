import { Effect, Schema } from "effect";

import { documentLabels, labelled } from "../labels.ts";
import { researchTool, type ToolResult } from "../tool.ts";

const pending = ({ query }: { readonly query: string }) =>
  ({ type: "search", query, scope: "kb", title: null }) as const;

export const searchContentTool = researchTool({
  name: "search_content",
  description:
    "Use FIRST only when you don't yet know which document holds the answer — hybrid search across the WHOLE knowledge base (all raw sources + all wiki articles), matching title, precis, author, and body text. Returns ranked excerpts each with a `path` and `chunk_index`. Once you have a specific path, do NOT search here again — use search_in_document to search inside it, or read_document to read it.",
  args: Schema.Struct({
    query: Schema.NonEmptyString.annotate({ description: "Search term or phrase" }),
  }),
  pending,
  run: (env, context, { query }) =>
    Effect.gen(function* () {
      const results = yield* env.search.passages(context, query);
      const source = yield* env.sources.resolve(context.vaultId, pending({ query }), {
        results: results.length,
        hits: yield* env.sources.hits(context.vaultId, results),
      });
      if (results.length === 0) {
        return { content: `No results found for: ${query}`, source } satisfies ToolResult;
      }
      const labels = yield* documentLabels(
        env,
        context,
        results.map((row) => row.path),
      );
      const shown = new Set<string>();
      const parts = results.map((row) => {
        const heading = row.heading.length > 0 ? ` — ${row.heading}` : "";
        const label = shown.has(row.path) ? "" : labelled(labels, row.path);
        shown.add(row.path);
        return `### ${row.path} [chunk ${row.chunkIndex}]${heading}\n${label}${row.body}`;
      });
      return {
        content:
          `Found ${results.length} results for '${query}'. Each result shows a document \`path\` and \`chunk_index\` — pass those to expand_context(path, start, end) to read the surrounding paragraphs, or read_document(path) for the whole document.\n\n` +
          parts.join("\n\n"),
        source,
      } satisfies ToolResult;
    }),
});
