import type { LinkedArticles } from "@great-minds/domain";
import { Effect, Schema } from "effect";

import { articleLinks } from "../../documents.ts";
import { researchTool, ToolMiss, type ToolResult } from "../tool.ts";

const pending = ({ path }: { readonly path: string }) =>
  ({ type: "links", path, title: null }) as const;

export const linkedArticlesTool = researchTool({
  name: "linked_articles",
  description:
    "Use when you have a wiki article `path` and want its neighbors in the citation graph — outgoing and incoming links — to follow related articles without reading their bodies. Returns linked titles + paths only. Do NOT use it to find passages or do topical search (use search_content / search_in_document). Pass a wiki article path, e.g. wiki/imperialism.md.",
  args: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description:
        "Wiki article path, e.g. wiki/imperialism.md (from a search hit or another article's links)",
    }),
  }),
  pending,
  run: (env, context, { path }) =>
    Effect.gen(function* () {
      if (!path.startsWith("wiki/")) {
        return yield* new ToolMiss({
          message: `${path} is not a wiki article — the link graph only covers wiki articles. Use search_content to find related material.`,
        });
      }
      const links = yield* articleLinks(
        env.vaultFiles.vault(context.vaultId),
        context.vaultId,
        path,
      );
      if (links === undefined) {
        return yield* new ToolMiss({ message: `Article not found: ${path}` });
      }
      const { outgoing, incoming } = links;
      const formatLinks = (rows: LinkedArticles["outgoing"]) =>
        rows.map((row) => `- [${row.title}](${row.file_path})`).join("\n") || "none";
      return {
        content:
          `# Links for ${path} [${context.vaultLabel}]\n\n` +
          `Outgoing (this article cites):\n${formatLinks(outgoing)}\n\n` +
          `Incoming (articles that cite this):\n${formatLinks(incoming)}`,
        source: yield* env.sources.resolve(context.vaultId, pending({ path }), {
          results: new Set([...outgoing, ...incoming].map((row) => row.file_path)).size,
        }),
      } satisfies ToolResult;
    }),
});
