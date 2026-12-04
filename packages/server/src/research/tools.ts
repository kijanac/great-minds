import { Effect, Option, Schema } from "effect";

import { ToolMiss, type VaultFacts } from "./tool.ts";
import { expandContextTool } from "./tools/expand-context.ts";
import { linkedArticlesTool } from "./tools/linked-articles.ts";
import { listArticlesTool } from "./tools/list-articles.ts";
import { queryDocumentsTool } from "./tools/query-documents.ts";
import { readDocumentTool } from "./tools/read-document.ts";
import { searchContentTool } from "./tools/search-content.ts";
import { searchInDocumentTool } from "./tools/search-in-document.ts";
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
];

const byName = new Map(tools.map((tool) => [tool.name, tool]));

export const jsonArguments = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const toolDefinitions = (vault: VaultFacts) =>
  tools.filter((tool) => tool.available(vault)).map((tool) => tool.definition(vault));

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
