import { Effect, Schema } from "effect";

import { chunkRange } from "../../../library/documents.ts";
import { passageHeading } from "../citations.ts";
import { documentLabels, labelled, titleOf } from "../labels.ts";
import { documentSource, researchTool, ToolInteger, ToolMiss, type ToolResult } from "../tool.ts";

const maxRangeChunks = 40;

const fetchRange = (rawStart: number, rawEnd: number) => {
  const start = Math.max(0, Math.min(rawStart, rawEnd));
  return { start, end: Math.min(Math.max(rawStart, rawEnd, start), start + maxRangeChunks - 1) };
};

const pending = (args: {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}) => ({
  ...documentSource(args.path),
  ...fetchRange(args.start, args.end),
});

export const expandContextTool = researchTool({
  name: "expand_context",
  description:
    "Use to fetch a specific `start`-`end` range of passage numbers you ALREADY obtained from a search hit or a read_document outline. Do NOT use it to explore a document — guessing a range (e.g. chunks 1-10) wastes turns; run search_in_document(path, query) first and expand only the chunks it returns.",
  args: Schema.Struct({
    path: Schema.NonEmptyString.annotate({
      description: "Document path from a search result or outline",
    }),
    start: ToolInteger.annotate({
      description: "First passage number to read (inclusive)",
    }),
    end: ToolInteger.annotate({
      description: "Last passage number to read (inclusive)",
    }),
  }),
  pending,
  run: (env, context, { path, start: rawStart, end: rawEnd }) =>
    Effect.gen(function* () {
      const { start, end } = fetchRange(rawStart, rawEnd);
      const chunks = yield* chunkRange(
        env.vaultFiles.vault(context.vaultId),
        env.storage,
        context.vaultId,
        path,
        start,
        end,
      );
      if (chunks.length === 0) {
        return yield* new ToolMiss({
          message: `No indexed passages at ${path} for passages ${start}–${end}. Check the path and range against a search hit or document outline.`,
        });
      }
      const labels = yield* documentLabels(env, context, [path]);
      const sections = chunks.map((chunk) => {
        const heading = chunk.heading.length > 0 ? `${chunk.heading}\n` : "";
        return `### ${passageHeading(context.citations, path, chunk.chunkIndex, titleOf(labels, path))}\n${heading}${chunk.body}`;
      });
      return {
        content:
          `# ${path} [${context.vaultLabel}] (passages ${chunks[0].chunkIndex}–${chunks[chunks.length - 1].chunkIndex})\n${labelled(labels, path)}\n` +
          sections.join("\n\n"),
        source: yield* env.sources.resolve(
          context.vaultId,
          pending({
            path,
            start: chunks[0].chunkIndex,
            end: chunks[chunks.length - 1].chunkIndex,
          }),
          { chunks: yield* env.sources.chunkCount(context.vaultId, path) },
        ),
      } satisfies ToolResult;
    }),
});
