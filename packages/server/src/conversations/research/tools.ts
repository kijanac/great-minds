import { Effect, Option, Schema } from "effect";

import { ToolMiss, type VaultFacts } from "./tool.ts";
import { expandContextTool } from "./tools/expand-context.ts";
import { linkedArticlesTool } from "./tools/linked-articles.ts";
import { listArticlesTool } from "./tools/list-articles.ts";
import { queryDocumentsTool } from "./tools/query-documents.ts";
import { readDocumentTool } from "./tools/read-document.ts";
import { searchContentTool } from "./tools/search-content.ts";
import { searchInDocumentTool } from "./tools/search-in-document.ts";
import { quoteTool } from "./tools/quote.ts";
import { webSearchTool } from "./tools/web-search.ts";

const tools = [
  readDocumentTool,
  expandContextTool,
  linkedArticlesTool,
  searchContentTool,
  listArticlesTool,
  searchInDocumentTool,
  queryDocumentsTool,
  webSearchTool,
  quoteTool,
];

const byName = new Map(tools.map((tool) => [tool.name, tool]));

export const jsonArguments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const answerToolName = "answer";

// Loop instructions are appended to one round's request and never stored in the conversation.
export const answerDirective =
  "Research is complete. Write the answer to the user now; everything you write in this reply is shown to the user. Cite by handle as the system prompt describes; quotation handles are only those the quote tool returned.";

export const researchNudge =
  "Continue your research by calling a tool. Call answer when your research is complete; text written before that is never shown to the user.";

export const answerNudge =
  "Write the answer to the user now, as text. Do not call any tools in this reply.";

// Consecutive research rounds without a tool call before the reply moves on to the answer anyway.
export const maxResearchNudges = 2;
// Answer rounds without text before the reply fails.
export const maxAnswerNudges = 1;

const answerToolDefinition = {
  type: "function",
  function: {
    name: answerToolName,
    description:
      "Call when your research is complete. Your next message is then the answer shown to the user. Text you write before calling this is never shown.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
} as const;

export const toolDefinitions = (vault: VaultFacts) => [
  ...tools.filter((tool) => tool.available(vault)).map((tool) => tool.definition(vault)),
  answerToolDefinition,
];

export const prepareTool = (call: { readonly name: string; readonly arguments: string }) =>
  Option.match(jsonArguments(call.arguments), {
    onNone: () =>
      Effect.fail(
        new ToolMiss({
          message: `The arguments for ${call.name} were not a JSON object. Call it again with valid JSON arguments.`,
        }),
      ),
    onSome: (args) =>
      byName.get(call.name)?.prepare(args) ??
      Effect.fail(new ToolMiss({ message: `There is no tool named ${call.name}.` })),
  });
