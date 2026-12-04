import { Effect, Schema } from "effect";

import { articleOrder, listArticlePage, listedArticleConditions } from "../../wiki.ts";
import { researchTool, ToolInteger, type ToolResult, truthyEntries } from "../tool.ts";

const articlesPerPage = 25;

const pending = (args: { readonly contains?: string; readonly sort?: string }) =>
  ({
    type: "query",
    filters: Object.fromEntries(truthyEntries({ contains: args.contains, sort: args.sort })),
  }) as const;

export const listArticlesTool = researchTool({
  name: "list_articles",
  description:
    "Use to BROWSE the wiki article index — the synthesized encyclopedia — by title and path, most-linked first (sort=central). Reach for it FIRST to orient on a concept, person, work, or '-ism', or to find a known article's real path before reading it. Returns titles + paths only, no body text. `contains` is a literal title/precis substring filter — for topical or fuzzy discovery use search_content instead.",
  args: Schema.Struct({
    contains: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Literal substring to match in an article's title/precis (not semantic — use search_content for meaning-based discovery)",
      }),
    ),
    sort: Schema.optionalKey(
      Schema.Literals(["central", "recent", "alpha"]).annotate({
        description:
          "central = most-linked first (best for orientation), recent = newest first, alpha = A–Z. Default central.",
      }),
    ),
    page: Schema.optionalKey(
      ToolInteger.annotate({ description: "1-based page number (default 1)" }),
    ),
  }),
  pending,
  run: (env, context, args) =>
    Effect.gen(function* () {
      const { contains, sort = "central" } = args;
      const page = Math.max(1, args.page ?? 1);
      const offset = (page - 1) * articlesPerPage;
      const listed = yield* listArticlePage(
        env.vaultFiles.vault(context.vaultId),
        { limit: articlesPerPage, offset },
        listedArticleConditions(context.vaultId, contains ? { contains } : {}),
        articleOrder[sort === "central" ? "linked" : sort === "alpha" ? "title" : "recent"],
      );
      const total = listed.pagination.total;
      const rows = listed.items;
      const source = yield* env.sources.resolve(context.vaultId, pending(args), { results: total });
      if (rows.length === 0) {
        return {
          content: contains
            ? `No article titles or precis contain '${contains}'. Try search_content for topical matches — it searches article bodies and raw sources too.`
            : "No wiki articles have been compiled yet.",
          source,
        } satisfies ToolResult;
      }
      const hi = offset + rows.length;
      const scope = contains ? ` matching '${contains}'` : "";
      const lines = rows.map((row) => `- ${row.title} — ${row.file_path}\n  ${row.precis}`);
      const more =
        hi < total ? `\n\nMore available — call list_articles(page=${page + 1}) to continue.` : "";
      return {
        content:
          `Articles ${offset + 1}–${hi} of ${total}${scope} (by ${sort}):\n\n` +
          lines.join("\n") +
          more,
        source,
      } satisfies ToolResult;
    }),
});
