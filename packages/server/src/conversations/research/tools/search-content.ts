import { Effect, Schema } from "effect";

import { passageHeading } from "../citations.ts";
import { documentLabels, labelled, titleOf } from "../labels.ts";
import { researchTool, type ToolResult } from "../tool.ts";

const pending = ({ query }: { readonly query: string }) =>
  ({ type: "search", query, scope: "kb", title: null }) as const;

export const searchContentTool = researchTool({
  name: "search_content",
  description:
    "Use FIRST only when you don't yet know which document holds the answer — hybrid search across the WHOLE knowledge base (all raw sources + all wiki articles), matching title, precis, author, and body text. Returns ranked passages, each headed by its citation handle (e.g. P3k9a.19) and its document path. Once you have a specific path, do NOT search here again — use search_in_document to search inside it, or read_document to read it.",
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
        return `### ${passageHeading(context.citations, row.path, row.chunkIndex, titleOf(labels, row.path))}${heading}\n${label}${row.body}`;
      });
      return {
        content:
          `Found ${results.length} results for '${query}'. Each passage is headed by its citation handle and its document path and passage number: cite it by the handle; pass the path and passage number to expand_context(path, start, end) to read the surrounding passages, or read_document(path) for the whole document.\n\n` +
          parts.join("\n\n"),
        source,
      } satisfies ToolResult;
    }),
});
