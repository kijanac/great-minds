import { passageMarkers, type OriginScope } from "@great-minds/domain";
import { Effect, Schema } from "effect";

import { userOwner, vaultOwner } from "../../../platform/storage.ts";
import { documentHandle } from "../citations.ts";
import { documentLabels, labelled, titleOf } from "../labels.ts";
import type { SourceDetail } from "../sources.ts";
import {
  documentSource,
  researchTool,
  type ResearchContext,
  type ToolEnv,
  ToolMiss,
  type ToolResult,
} from "../tool.ts";

const readWholeLimit = 20_000;

const pending = ({ path }: { readonly path: string }) => documentSource(path);

export const readDocument = (
  env: ToolEnv,
  context: ResearchContext,
  path: string,
  scope: OriginScope,
  emitSource = true,
): Effect.Effect<ToolResult, ToolMiss> =>
  Effect.gen(function* () {
    const read =
      scope === "personal"
        ? env.storage.readText(userOwner(context.userId), path)
        : env.storage.readText(vaultOwner(context.vaultId), path);
    const content = yield* read.pipe(
      Effect.mapError(() => new ToolMiss({ message: `Document not found: ${path}` })),
    );
    const chunks =
      scope === "personal" ? undefined : yield* env.sources.chunkCount(context.vaultId, path);
    const readSource = (detail: SourceDetail) =>
      emitSource
        ? env.sources.resolve(context.vaultId, pending({ path }), {
            ...detail,
            ...(chunks === undefined ? {} : { chunks }),
          })
        : Effect.succeed(undefined);
    if (scope === "personal")
      return {
        content: `# ${path} [${context.vaultLabel}]\n\n${content}`,
        source: yield* readSource({ full: true }),
      };
    const labels = yield* documentLabels(env, context, [path]);
    const full = content.length <= readWholeLimit;
    const handle = documentHandle(
      context.citations,
      path,
      titleOf(labels, path),
      full ? passageMarkers(content).map((marker) => marker.passage) : [],
    );
    if (full) {
      return {
        content:
          `# ${path} [${context.vaultLabel}]\nCite this document as ${handle}; cite one passage as ${handle}.N, where N is the number after ^p at the end of that passage.\n\n` +
          content,
        source: yield* readSource({ full: true }),
      };
    }
    const outline = yield* env.sources.outline(context.vaultId, path);
    const header = `# ${path} [${context.vaultLabel}]\n${labelled(labels, path)}Cite this document as ${handle}; cite one passage as ${handle}.N.\n`;
    if (outline.length === 0)
      return {
        content:
          header +
          `This document is large (${content.length.toLocaleString("en-US")} chars) and is not searchable yet: indexing it for search has not completed, so search_in_document and expand_context cannot reach its text. Tell the user it is not searchable yet rather than treating it as empty.`,
        source: yield* readSource({}),
      };
    const lines = outline.map(
      (section) =>
        `- passages ${section.start}–${section.end}: ${section.heading || "(no heading)"}`,
    );
    return {
      content:
        header +
        `This document is large (${content.length.toLocaleString("en-US")} chars) — do NOT read it from the top. To find the passages relevant to your question, call search_in_document(path, query). Use expand_context(path, start, end) only on a range a search hit or a specific section below points to.\n\n` +
        "Section outline (a map, not the text):\n\n" +
        lines.join("\n"),
      source: yield* readSource({ outline: true }),
    };
  });

export const readDocumentTool = researchTool({
  name: "read_document",
  description:
    "Use to read a document you already have the `path` for. A small document is returned in full; a LARGE document returns only a section OUTLINE, not its text. If you have a query and the document is large, do NOT use this to read it — use search_in_document(path, query) to jump to the relevant passages. Read an outlined section with expand_context(path, start, end).",
  args: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description: "Document path, as returned by another tool",
    }),
  }),
  pending,
  run: (env, context, { path }) => readDocument(env, context, path, "vault"),
});
