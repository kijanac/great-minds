import type { VaultFiles } from "@great-minds/database";
import type {
  QuerySourceArticle,
  QuerySourceData,
  QuerySourceSearch,
  Uuid,
} from "@great-minds/domain";
import { Data, Effect, Schema } from "effect";

import type { AppConfig } from "../config.ts";
import type { EmbeddingBatchFailed } from "../embeddings.ts";
import type { LanguageModel, LlmToolDefinition } from "../llm.ts";
import type { StructuredLogger } from "../logging.ts";
import type { ParallelSearchService } from "../parallel.ts";
import type { SearchService } from "../search.ts";
import type { ContentStorage } from "../storage.ts";
import type { VaultConfigFile, VaultConfigMalformed } from "../vault-config.ts";
import type { Sources } from "./sources.ts";
import type { QueryExecutionState } from "./state.ts";

export type ResearchContext = QueryExecutionState;

export type ToolEnv = {
  readonly vaultFiles: VaultFiles["Service"];
  readonly storage: ContentStorage["Service"];
  readonly search: SearchService["Service"];
  readonly parallel: ParallelSearchService["Service"];
  readonly languageModel: LanguageModel["Service"];
  readonly logger: StructuredLogger["Service"];
  readonly config: AppConfig["Service"];
  readonly sources: Sources;
  readonly vaultConfig: (vaultId: Uuid) => Effect.Effect<VaultConfigFile, VaultConfigMalformed>;
};

export type VaultFacts = {
  readonly tags: readonly string[];
  readonly fields: VaultConfigFile["enrichedFields"];
  readonly webSearch: boolean;
};

export type ToolResult = {
  readonly content: string;
  readonly source?: QuerySourceData;
};

export type SourceDetail = Pick<QuerySourceArticle, "full" | "outline" | "chunks"> &
  Pick<QuerySourceSearch, "results" | "hits">;

export class ToolMiss extends Data.TaggedError("ToolMiss")<{
  readonly message: string;
}> {}

export const ToolInteger = Schema.Union([Schema.Int, Schema.NumberFromString]).pipe(
  Schema.decodeTo(Schema.Int),
);

export const truthyEntries = (args: Record<string, unknown>) =>
  Object.entries(args).filter(([, value]) => Boolean(value));

export const documentSource = (path: string) => ({
  type: path.startsWith("wiki/") ? ("article" as const) : ("raw" as const),
  document_id: null,
  path,
  title: null,
});

type ToolRun = Effect.Effect<ToolResult, ToolMiss | EmbeddingBatchFailed>;

export type PreparedTool = {
  readonly pending: QuerySourceData;
  readonly run: (env: ToolEnv, context: ResearchContext) => ToolRun;
};

export type ResearchTool = {
  readonly name: string;
  readonly available: (vault: VaultFacts) => boolean;
  readonly definition: (vault: VaultFacts) => LlmToolDefinition;
  readonly prepare: (args: unknown) => Effect.Effect<PreparedTool, ToolMiss>;
};

export const researchTool = <Args extends Schema.Codec<unknown, unknown>>(tool: {
  readonly name: string;
  readonly description: string;
  readonly describeVault?: (vault: VaultFacts) => string;
  readonly args: Args;
  readonly available?: (vault: VaultFacts) => boolean;
  readonly pending: (args: Args["Type"]) => QuerySourceData;
  readonly run: (env: ToolEnv, context: ResearchContext, args: Args["Type"]) => ToolRun;
}): ResearchTool => {
  const decode = Schema.decodeUnknownEffect(tool.args);
  const parameters = Schema.toJsonSchemaDocument(Schema.toType(tool.args)).schema;
  return {
    name: tool.name,
    available: tool.available ?? (() => true),
    definition: (vault) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description + (tool.describeVault?.(vault) ?? ""),
        parameters,
      },
    }),
    prepare: (input) =>
      decode(input).pipe(
        Effect.mapError((error) => new ToolMiss({ message: error.message })),
        Effect.map((args) => ({
          pending: tool.pending(args),
          run: (env, context) => tool.run(env, context, args),
        })),
      ),
  };
};
