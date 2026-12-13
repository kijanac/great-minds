import { Effect, Schema } from "effect";

import { chunkRange } from "../../../library/documents.ts";
import { findQuote, lookupPassage, quoteLine, registerQuote } from "../citations.ts";
import { researchTool, type ToolResult } from "../tool.ts";

const maxQuotes = 12;

const QuoteRequest = Schema.Struct({
  passage: Schema.NonEmptyString.annotate({
    description:
      "Handle of the passage the quotation is in, as a research tool showed it (e.g. P3k9a.19)",
  }),
  start: Schema.NonEmptyString.annotate({
    description: "The quotation's first words, exactly as they appear in the passage",
  }),
  end: Schema.NonEmptyString.annotate({
    description: "The quotation's last words, exactly as they appear in the passage",
  }),
});

export const quoteTool = researchTool({
  name: "quote",
  description:
    "Register quotations before you write the answer. For each, give the passage handle and the quotation's first and last words exactly as they appear; the server finds the span in that passage and returns a quote handle (e.g. Q7m2cx) with the exact text. In the answer, put the quote handle in square brackets, [Q7m2cx], where the quotation goes: the server writes the quoted words and their citation. Never type quoted words yourself. A quotation that isn't in the passage comes back as a miss: correct the words or drop it.",
  args: Schema.Struct({
    quotes: Schema.Array(QuoteRequest).annotate({
      description: `One or more quotations to register (at most ${maxQuotes})`,
    }),
  }),
  pending: () => undefined,
  run: (env, context, { quotes }) =>
    Effect.gen(function* () {
      const lines = yield* Effect.forEach(quotes.slice(0, maxQuotes), (request) =>
        Effect.gen(function* () {
          const ref = lookupPassage(context.citations, request.passage);
          if (ref === null || ref.passage === null)
            return `${request.passage}: not a passage handle a research tool showed in this conversation. Use the handle in a passage heading, e.g. P3k9a.19.`;
          const passage = ref.passage;
          const [chunk] = yield* chunkRange(
            env.vaultFiles.vault(context.vaultId),
            env.storage,
            context.vaultId,
            ref.path,
            passage,
            passage,
          );
          if (chunk === undefined)
            return `${request.passage}: passage ${passage} of ${ref.path} is not indexed.`;
          const match = findQuote(chunk.body, request.start, request.end);
          if (match.kind === "missing")
            return `${request.passage}: no match — ${match.reason}. Copy the words exactly from the passage text, or drop this quotation.`;
          const handle = registerQuote(context.citations, ref.path, passage, match.text);
          return quoteLine(handle, request.passage, match.text);
        }),
      );
      const dropped =
        quotes.length > maxQuotes
          ? [`${quotes.length - maxQuotes} more not registered: at most ${maxQuotes} per call.`]
          : [];
      return {
        content: [...lines, ...dropped].join("\n"),
      } satisfies ToolResult;
    }),
});
