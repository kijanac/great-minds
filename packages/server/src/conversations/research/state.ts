import { FileFingerprint, QuerySourceData, Uuid } from "@great-minds/domain";
import { Schema } from "effect";

import { LlmMessageSchema, LlmToolDefinitionSchema } from "../../platform/llm.ts";
import { CitationRegistry } from "./citations.ts";

const QueryTraceSchema = Schema.Struct({
  articlesRead: Schema.mutableKey(Schema.Number),
  sourcesRead: Schema.mutableKey(Schema.Number),
  searches: Schema.mutableKey(Schema.Number),
  llmRounds: Schema.mutableKey(Schema.Number),
  toolCalls: Schema.mutableKey(Schema.Number),
});

export const OriginPassage = Schema.Struct({
  fromEnd: Schema.Int.check(Schema.isGreaterThan(0)),
  text: Schema.NonEmptyString,
});
export type OriginPassage = typeof OriginPassage.Type;

export const QueryExecutionState = Schema.Struct({
  userId: Uuid,
  vaultId: Uuid,
  question: Schema.String,
  typedQuestion: Schema.String,
  vaultLabel: Schema.String,
  mode: Schema.Literals(["query", "btw"]),
  correlationId: Schema.String,
  tools: Schema.Array(LlmToolDefinitionSchema),
  phase: Schema.mutableKey(Schema.Literals(["research", "answer"])),
  nudges: Schema.mutableKey(Schema.Number),
  // The research round that only called `answer`, replayed in the answer round's request so the
  // model keeps that round's reasoning; never stored in the conversation.
  answerCall: Schema.mutableKey(
    Schema.NullOr(Schema.Struct({ id: Schema.String, reasoning: Schema.String })),
  ),
  citations: CitationRegistry,
  messages: Schema.mutable(Schema.Array(LlmMessageSchema)),
  turnStart: Schema.mutableKey(Schema.Number),
  originPassages: Schema.optionalKey(Schema.Array(OriginPassage)),
  recap: Schema.mutableKey(
    Schema.optionalKey(
      Schema.Struct({
        text: Schema.NonEmptyString,
        prefixLength: Schema.Int.check(Schema.isGreaterThan(0)),
        researchMessages: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      }),
    ),
  ),
  webSearchEnabled: Schema.Boolean,
  trace: QueryTraceSchema,
  replyId: Schema.optionalKey(Uuid),
  charges: Schema.mutableKey(
    Schema.optionalKey(
      Schema.mutable(
        Schema.Array(
          Schema.Union([
            Schema.Struct({ model: Schema.String, cost: Schema.Number }),
            Schema.Struct({ model: Schema.String, generationId: Schema.String }),
          ]),
        ),
      ),
    ),
  ),
  systemPromptHash: FileFingerprint,
  costUsd: Schema.optionalKey(Schema.Number),
  fallbackGenerationIds: Schema.optionalKey(Schema.Array(Schema.String)),
  selectedModel: Schema.mutableKey(Schema.NullOr(Schema.String)),
  models: Schema.NonEmptyArray(Schema.NonEmptyString),
  modelIndex: Schema.mutableKey(Schema.Number),
  startedAt: Schema.Number,
});
export type QueryExecutionState = typeof QueryExecutionState.Type;

export const QueryPreparedToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.String,
  pendingSource: Schema.optionalKey(QuerySourceData),
});
export type QueryPreparedToolCall = typeof QueryPreparedToolCall.Type;
