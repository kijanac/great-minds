import { SourceQuery } from "@great-minds/domain";
import { Effect, Schema } from "effect";

import { sourceSummary } from "../../../sources/document-metadata.ts";
import { querySourceRows } from "../../../sources/source-query.ts";
import { researchTool, ToolMiss, type ToolResult, truthyEntries } from "../tool.ts";

const pending = (args: Record<string, unknown>) =>
  ({ type: "query", filters: Object.fromEntries(truthyEntries(args)) }) as const;

export const queryDocumentsTool = researchTool({
  name: "query_documents",
  description:
    "Use when the question names a STRUCTURED attribute of raw sources — a tag, author, genre, date/date-range, or one of this vault's own metadata fields (e.g. 'sources by X', 'everything tagged Y', 'written after Z'). Filters by metadata, not text content. Results report the total that match; page through them with offset. Do NOT use it for topical/conceptual questions (use search_content), and do NOT use it for wiki articles (use list_articles). A source's tags appear on its search hits and reads; a tag filter ignores case, spaces, underscores, hyphens and a plural s. ",
  describeVault: ({ fields }) =>
    fields.length > 0
      ? `This vault's own fields (filter with fields: {name: value}): ${fields
          .map(
            (field) =>
              `${field.name} (${field.type}${field.description === "" ? "" : `: ${field.description}`})`,
          )
          .join("; ")}.`
      : "This vault declares no metadata fields of its own.",
  args: Schema.Struct({
    ...SourceQuery.fields,
    limit: Schema.optionalKey(
      Schema.Int.annotate({ description: "Results per call (default 20, at most 50)" }),
    ),
    offset: Schema.optionalKey(
      Schema.Int.annotate({ description: "Skip this many results, to page through a total" }),
    ),
  }),
  pending,
  run: (env, context, args) =>
    Effect.gen(function* () {
      const config = yield* env
        .vaultConfig(context.vaultId)
        .pipe(Effect.mapError((error) => new ToolMiss({ message: error.message })));
      const limit = Math.max(1, Math.min(50, args.limit ?? 20));
      const offset = Math.max(0, args.offset ?? 0);
      const page = yield* querySourceRows(
        env.vaultFiles.vault(context.vaultId),
        config,
        { ...args, limit, offset },
        20,
      ).pipe(Effect.mapError((error) => new ToolMiss({ message: error.detail })));
      const source = yield* env.sources.resolve(context.vaultId, pending(args), {
        results: page.total,
      });
      if (page.rows.length === 0) {
        const filters = Object.fromEntries(
          truthyEntries({ ...args, limit, offset: offset === 0 ? undefined : offset }),
        );
        return {
          content:
            page.total === 0
              ? `No documents match the filters: ${JSON.stringify(filters)}`
              : `No documents past offset ${offset}; ${page.total} match the filters: ${JSON.stringify(filters)}`,
          source,
        } satisfies ToolResult;
      }
      const declared = config.enrichedFields.map((field) => field.name);
      const summaries = page.rows.map(sourceSummary);
      const parts = summaries.map((row) => {
        const lines = [`### ${row.title ?? row.file_path}`, `  [raw] ${row.file_path}`];
        if (row.author !== null) lines[1] += ` by ${row.author}`;
        if (row.published_date !== null) lines[1] += ` (${row.published_date})`;
        if (row.genre !== null) lines.push(`  genre: ${row.genre}`);
        if (row.tags.length > 0) lines.push(`  tags: ${row.tags.join(", ")}`);
        for (const name of declared) {
          const value = row.derived_extras[name];
          const shown = typeof value === "string" ? value : value?.join(", ");
          if (shown) lines.push(`  ${name}: ${shown}`);
        }
        return lines.join("\n");
      });
      const last = offset + page.rows.length;
      const more =
        last < page.total
          ? ` Call again with offset ${last} for the next ${Math.min(limit, page.total - last)}.`
          : "";
      return {
        content: `Showing ${offset + 1}-${last} of ${page.total} documents.${more}\n\n${parts.join("\n\n")}`,
        source,
      } satisfies ToolResult;
    }),
});
