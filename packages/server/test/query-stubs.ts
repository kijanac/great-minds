import { Effect, Layer, Option, Stream } from "effect";

import { EmbeddingsService } from "../src/platform/embeddings.ts";
import { CostLookupService } from "../src/platform/llm-costs.ts";
import {
  LanguageModel,
  type CompleteInput,
  type LlmUsage,
  type ModelCompletion,
  type ProviderFailure,
  type ModelStreamPart,
  ProviderRateLimited,
  type StreamChatInput,
} from "../src/platform/llm.ts";
import {
  type ParallelSearchInput,
  ParallelSearchService,
  type ParallelSearchResult,
} from "../src/platform/parallel.ts";

type ModelRequestError = ProviderFailure;

type StreamScript =
  | {
      readonly kind: "stream";
      readonly stream: Stream.Stream<ModelStreamPart, ModelRequestError>;
    }
  | {
      readonly kind: "parts";
      readonly parts: readonly ModelStreamPart[];
      readonly errorAfterParts?: ModelRequestError;
    }
  | {
      readonly kind: "fail";
      readonly error: ModelRequestError;
    };

type CompleteScript = ModelCompletion | Effect.Effect<ModelCompletion, ModelRequestError>;

export const retryableModelError = (message = "rate limited") =>
  new ProviderRateLimited({ message });

export const toolCallPart = (
  index: number,
  id: string,
  name: string,
  args: Record<string, unknown>,
): ModelStreamPart => ({
  type: "tool_call_delta",
  delta: {
    index,
    id,
    name,
    argumentsDelta: JSON.stringify(args),
  },
});

export const finishPart = (
  finishReason: string | null,
  generationId?: string,
  usage?: LlmUsage,
): ModelStreamPart => ({
  type: "finish",
  finishReason,
  generationId,
  usage,
});

export const tokenPart = (text: string): ModelStreamPart => ({ type: "token", text });

// The research round that ends research: the next round is the answer.
export const answerRound = (id = "answer-call") =>
  ({
    kind: "parts",
    parts: [toolCallPart(0, id, "answer", {}), finishPart("tool_calls")],
  }) as const;

export const malformedToolCallPart = (
  index: number,
  id: string,
  name: string,
  argumentsDelta: string,
): ModelStreamPart => ({
  type: "tool_call_delta",
  delta: { index, id, name, argumentsDelta },
});

export const makeScriptedLanguageModel = (options: {
  readonly streams?:
    | readonly StreamScript[]
    | ((input: StreamChatInput) => StreamScript | undefined);
  readonly completions?: readonly CompleteScript[];
}) => {
  const streamScripts =
    typeof options.streams === "function" ? options.streams : [...(options.streams ?? [])];
  const completionScripts = [...(options.completions ?? [])];
  const streamCalls: StreamChatInput[] = [];
  const completeCalls: CompleteInput[] = [];
  const service = {
    streamChat: (input: StreamChatInput) => {
      streamCalls.push(structuredClone(input));
      const script =
        typeof streamScripts === "function" ? streamScripts(input) : streamScripts.shift();
      if (script === undefined) return Stream.die(new Error("No scripted stream response"));
      if (script.kind === "stream") return script.stream;
      if (script.kind === "fail") return Stream.fail(script.error);
      const parts = Stream.fromIterable(script.parts);
      return script.errorAfterParts === undefined
        ? parts
        : Stream.concat(parts, Stream.fail(script.errorAfterParts));
    },
    complete: (input: CompleteInput) =>
      Effect.suspend(() => {
        completeCalls.push(input);
        const script = completionScripts.shift();
        if (script === undefined) {
          return Effect.die(new Error("No scripted completion response"));
        }
        return Effect.isEffect(script) ? script : Effect.succeed(script);
      }),
  };
  return {
    streamCalls,
    completeCalls,
    layer: Layer.succeed(LanguageModel, service),
  };
};

export const makeCostLookup = (costs: ReadonlyMap<string, number>) => {
  const lookups: string[] = [];
  return {
    lookups,
    layer: Layer.succeed(CostLookupService, {
      lookupGenerationCost: (generationId: string) => {
        lookups.push(generationId);
        return Effect.succeed(Option.fromUndefinedOr(costs.get(generationId)));
      },
    }),
  };
};

export const makeEmbeddings = (vectors: ReadonlyMap<string, readonly number[]>) => {
  const calls: string[][] = [];
  return {
    calls,
    layer: Layer.succeed(EmbeddingsService, {
      embed: (texts: readonly string[]) =>
        Effect.sync(() => {
          calls.push([...texts]);
          return texts.map((text) => {
            const vector = vectors.get(text);
            if (vector === undefined) {
              throw new Error(`No embedding stub for ${text}`);
            }
            return vector;
          });
        }),
    }),
  };
};

export const makeParallelSearch = (results: readonly ParallelSearchResult[] = []) => {
  const calls: ParallelSearchInput[] = [];
  return {
    calls,
    layer: Layer.succeed(ParallelSearchService, {
      hasApiKey: true,
      search: (input: ParallelSearchInput) =>
        Effect.sync(() => {
          calls.push(input);
          return results;
        }),
    }),
  };
};

export const makeDisabledParallelSearch = () =>
  Layer.succeed(ParallelSearchService, {
    hasApiKey: false,
    search: () => Effect.die(new Error("Parallel should not be called")),
  });
