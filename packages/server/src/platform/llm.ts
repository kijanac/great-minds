import {
  Clock,
  Context,
  Data,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Random,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { errorDetails } from "@great-minds/domain";
import * as Sse from "effect/encoding/Sse";
import { Headers, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";

import {
  AppConfig,
  optionalRedactedValue,
  resolveModel,
  type ModelPrice,
  type Provider,
  type ReasoningEffort,
  type OpenRouterPin,
  type RequestProfile,
} from "./config.ts";

export const LlmToolDefinitionSchema = Schema.Struct({
  type: Schema.Literal("function"),
  function: Schema.Struct({
    name: Schema.String,
    description: Schema.String,
    parameters: Schema.Record(Schema.String, Schema.Unknown),
  }),
});
export type LlmToolDefinition = typeof LlmToolDefinitionSchema.Type;

export const LlmTextContentPartSchema = Schema.Struct({
  type: Schema.Literal("text"),
  text: Schema.String,
  cache_control: Schema.optionalKey(Schema.Struct({ type: Schema.Literal("ephemeral") })),
});

export const LlmAssistantToolCallSchema = Schema.Struct({
  id: Schema.String,
  type: Schema.Literal("function"),
  function: Schema.Struct({ name: Schema.String, arguments: Schema.String }),
});
export type LlmAssistantToolCall = typeof LlmAssistantToolCallSchema.Type;

export const LlmMessageSchema = Schema.Union([
  Schema.Struct({
    role: Schema.Literals(["system", "user", "assistant"] as const),
    content: Schema.Union([Schema.String, Schema.Null, Schema.Array(LlmTextContentPartSchema)]),
    tool_calls: Schema.optionalKey(Schema.Array(LlmAssistantToolCallSchema)),
    reasoning_content: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    role: Schema.Literal("tool"),
    tool_call_id: Schema.String,
    content: Schema.String,
  }),
]);
export type LlmMessage = typeof LlmMessageSchema.Type;

export const withoutReasoning = (message: LlmMessage): LlmMessage => {
  if (message.role === "tool" || message.reasoning_content === undefined) return message;
  const { reasoning_content: _, ...rest } = message;
  return rest;
};

export type LlmToolCallDelta = {
  readonly index: number;
  readonly id?: string;
  readonly name?: string;
  readonly argumentsDelta?: string;
};

export type LlmUsage = {
  readonly promptTokens?: number;
  readonly completionTokens?: number;
  readonly totalTokens?: number;
  readonly cachedTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly cost?: number;
};

export type ModelStreamPart =
  | {
      readonly type: "token";
      readonly text: string;
    }
  | {
      readonly type: "tool_call_delta";
      readonly delta: LlmToolCallDelta;
    }
  | {
      readonly type: "reasoning";
      readonly text: string;
    }
  | {
      readonly type: "finish";
      readonly finishReason: string | null;
      readonly generationId?: string;
      readonly usage?: LlmUsage;
    };

export type ToolChoice = "required" | "auto";

export type StreamChatInput = {
  readonly model: string;
  readonly messages: readonly LlmMessage[];
  readonly tools: readonly LlmToolDefinition[];
  readonly toolChoice: ToolChoice;
  readonly maxTokens?: number;
  readonly sessionId?: string;
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
};

export type CompleteInput = {
  readonly model: string;
  readonly maxTokens?: number;
  readonly messages: readonly LlmMessage[];
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly responseFormat?: "json_object" | Record<string, unknown>;
  readonly requestProfile?: RequestProfile;
  readonly sessionId?: string;
};

export type ModelCompletion = {
  readonly text: string;
  readonly finishReason?: string | null;
  readonly generationId?: string;
  readonly usage?: LlmUsage;
};

type LanguageModelShape = {
  readonly streamChat: (input: StreamChatInput) => Stream.Stream<ModelStreamPart, ProviderFailure>;
  readonly complete: (input: CompleteInput) => Effect.Effect<ModelCompletion, ProviderFailure>;
};

export class LanguageModel extends Context.Service<LanguageModel, LanguageModelShape>()(
  "@great-minds/server/LanguageModel",
) {}

export class ProviderRateLimited extends Schema.TaggedError<ProviderRateLimited>()(
  "ProviderRateLimited",
  {
    message: Schema.String,
    until: Schema.optional(Schema.DateTimeUtcFromMillis),
  },
) {}

export class ModelProviderError extends Data.TaggedError("ModelProviderError")<{
  readonly message: string;
  readonly cause?: unknown;
  readonly issue?: Schema.SchemaError["issue"];
  readonly transient?: boolean;
  readonly timedOut?: boolean;
}> {}

export const stripJsonFence = (raw: string) =>
  raw.replace(/^```(?:json)?\n?/, "").replace(/\n?```$/, "");

const ERROR_BODY_LIMIT = 500;
const streamChunkTimeoutMs = 30_000;
const PROVIDER_RETRIES = 2;
const PROVIDER_BACKOFF = "500 millis";
const PROVIDER_BACKOFF_LIMIT = Duration.seconds(8);
export const PROVIDER_WAIT_LIMIT = Duration.seconds(60);

export type ProviderFailure = ProviderRateLimited | ModelProviderError;

export const waitAsked = (error: ProviderFailure, now: number) =>
  error._tag === "ProviderRateLimited" && error.until !== undefined
    ? Duration.millis(Math.max(0, DateTime.toEpochMillis(error.until) - now))
    : Duration.zero;

export const providerRetry = {
  times: PROVIDER_RETRIES,
  while: (error: ProviderFailure) =>
    error._tag === "ProviderRateLimited"
      ? Effect.map(Clock.currentTimeMillis, (now) =>
          Duration.isLessThanOrEqualTo(waitAsked(error, now), PROVIDER_WAIT_LIMIT),
        )
      : Effect.succeed(error.transient === true),
  schedule: Schedule.exponential(PROVIDER_BACKOFF).pipe(
    Schedule.modifyDelay(
      ({ input, duration, now }: Schedule.Metadata<Duration.Duration, ProviderFailure>) =>
        Effect.map(Random.nextBetween(0.75, 1), (jitter) =>
          Duration.max(
            waitAsked(input, now),
            Duration.times(Duration.min(duration, PROVIDER_BACKOFF_LIMIT), jitter),
          ),
        ),
    ),
  ),
};

const rateLimited = (message: string, headers: Headers.Headers) =>
  Effect.flatMap(Clock.currentTimeMillis, (now) => {
    const retryAfter = Result.getOrUndefined(Headers.parseRetryAfter(headers["retry-after"] ?? ""));
    const until =
      retryAfter === undefined
        ? undefined
        : DateTime.makeUnsafe(now + Duration.toMillis(Headers.retryAfterDelay(retryAfter, now)));
    return Effect.fail(new ProviderRateLimited({ message, until }));
  });

export const sendToProvider = (
  client: HttpClient.HttpClient,
  label: string,
  url: string,
  apiKey: string | undefined,
  body: unknown,
) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
    );
    const response = yield* client
      .execute(apiKey === undefined ? request : HttpClientRequest.bearerToken(request, apiKey))
      .pipe(
        Effect.mapError(
          (cause) =>
            new ModelProviderError({ message: `${label} request failed`, cause, transient: true }),
        ),
      );
    if (response.status === 429)
      return yield* rateLimited(
        `${label} rate limited request (${yield* responseDetail(response)})`,
        response.headers,
      );
    if (response.status < 200 || response.status > 299)
      return yield* new ModelProviderError({
        message: `${label} returned ${yield* responseDetail(response)}`,
        transient: response.status >= 500,
      });
    return response;
  });

const maybe = <S extends Schema.Top>(schema: S) => Schema.optionalKey(Schema.NullOr(schema));

const WireUsage = Schema.Struct({
  prompt_tokens: maybe(Schema.Number),
  completion_tokens: maybe(Schema.Number),
  total_tokens: maybe(Schema.Number),
  prompt_tokens_details: maybe(
    Schema.Struct({
      cached_tokens: maybe(Schema.Number),
      cache_write_tokens: maybe(Schema.Number),
    }),
  ),
  cost: maybe(Schema.Number),
});

const WireToolCallDelta = Schema.Struct({
  index: maybe(Schema.Number),
  id: maybe(Schema.String),
  function: maybe(
    Schema.Struct({
      name: maybe(Schema.String),
      arguments: maybe(Schema.String),
    }),
  ),
});

const WireStreamChunk = Schema.Struct({
  error: Schema.optionalKey(Schema.Unknown),
  id: maybe(Schema.String),
  usage: maybe(WireUsage),
  choices: maybe(
    Schema.Array(
      Schema.Struct({
        delta: maybe(
          Schema.Struct({
            content: maybe(Schema.String),
            reasoning: maybe(Schema.String),
            reasoning_content: maybe(Schema.String),
            tool_calls: maybe(Schema.Array(WireToolCallDelta)),
          }),
        ),
        finish_reason: maybe(Schema.String),
      }),
    ),
  ),
});
const decodeWireStreamChunk = Schema.decodeEffect(Schema.fromJsonString(WireStreamChunk));

const WireCompletion = Schema.Struct({
  id: maybe(Schema.String),
  usage: maybe(WireUsage),
  choices: maybe(
    Schema.Array(
      Schema.Struct({
        message: maybe(Schema.Struct({ content: maybe(Schema.String) })),
        finish_reason: maybe(Schema.String),
      }),
    ),
  ),
});
const decodeWireCompletion = Schema.decodeUnknownEffect(WireCompletion);

export const priceCost = (
  price: ModelPrice | undefined,
  promptTokens: number | undefined,
  completionTokens: number | undefined,
) =>
  price === undefined || promptTokens === undefined || completionTokens === undefined
    ? undefined
    : (promptTokens * price.inputPerMillion + completionTokens * price.outputPerMillion) /
      1_000_000;

const usageFrom = (
  usage: typeof WireUsage.Type | null | undefined,
  price: ModelPrice | undefined,
): LlmUsage | undefined => {
  if (usage === undefined || usage === null) {
    return undefined;
  }
  const promptTokens = usage.prompt_tokens ?? undefined;
  const completionTokens = usage.completion_tokens ?? undefined;
  const totalTokens = usage.total_tokens ?? undefined;
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? undefined;
  const cacheWriteTokens = usage.prompt_tokens_details?.cache_write_tokens ?? undefined;
  const cost = usage.cost ?? priceCost(price, promptTokens, completionTokens);
  if (
    promptTokens === undefined &&
    completionTokens === undefined &&
    totalTokens === undefined &&
    cost === undefined
  ) {
    return undefined;
  }
  return { promptTokens, completionTokens, totalTokens, cachedTokens, cacheWriteTokens, cost };
};

const responseDetail = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.match({
      onSuccess: (text) => text.slice(0, ERROR_BODY_LIMIT),
      onFailure: (error) => `response body unreadable: ${errorDetails(error).message}`,
    }),
    Effect.map((body) => {
      const retryAfter = response.headers["retry-after"];
      return [
        String(response.status),
        retryAfter === undefined ? "" : `retry-after ${retryAfter}`,
        body,
      ]
        .filter((part) => part !== "")
        .join(": ");
    }),
  );

const OPENROUTER_DEFAULTS: Provider = {
  name: "openrouter",
  kind: "openrouter",
  url: "",
  apiKey: Option.none(),
};

const reasoningField = (provider: Provider, effort: ReasoningEffort | undefined) =>
  effort === undefined
    ? {}
    : provider.kind === "openrouter"
      ? { reasoning: { effort } }
      : { reasoning_effort: effort };

// A pinned model is served by its one provider, at its quantization, or not at all; otherwise
// OpenRouter routes by throughput. require_parameters is part of the pin: in a live check on
// 2026-12-13 (one request each) only the request with it was billed at the FP8 price.
const openRouterRouting = (only: OpenRouterPin | undefined) =>
  only === undefined
    ? { allow_fallbacks: true, sort: "throughput" }
    : {
        order: [only.provider],
        allow_fallbacks: false,
        require_parameters: true,
        ...(only.quantization === undefined ? {} : { quantizations: [only.quantization] }),
      };

const streamRequestBody = (
  provider: Provider,
  model: string,
  input: StreamChatInput,
  only: OpenRouterPin | undefined = undefined,
) => ({
  model,
  messages: input.messages,
  ...(input.tools.length === 0 ? {} : { tools: input.tools, tool_choice: input.toolChoice }),
  max_tokens: input.maxTokens,
  temperature: input.temperature,
  ...reasoningField(provider, input.reasoningEffort),
  stream: true,
  stream_options: { include_usage: true },
  ...(provider.kind === "openrouter"
    ? {
        usage: { include: true },
        provider: { ...openRouterRouting(only), require_parameters: true },
        cache_control: { type: "ephemeral" },
        ...(input.sessionId === undefined ? {} : { session_id: input.sessionId }),
      }
    : {}),
});

export const completionRequestBody = (
  input: CompleteInput,
  provider: Provider = OPENROUTER_DEFAULTS,
  model: string = input.model,
  only: OpenRouterPin | undefined = undefined,
) => {
  const responseFormat =
    typeof input.responseFormat === "string"
      ? { type: input.responseFormat }
      : input.responseFormat;
  const common = {
    model,
    messages: input.messages,
    ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    ...reasoningField(provider, input.reasoningEffort),
    response_format: responseFormat,
    ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
  };
  if (provider.kind === "openai") return { ...common, stream: false };
  const session = input.sessionId === undefined ? {} : { session_id: input.sessionId };
  if (input.requestProfile === "compile") {
    return {
      ...common,
      ...session,
      usage: { include: true },
      provider: only === undefined ? { require_parameters: true } : openRouterRouting(only),
    };
  }
  return {
    ...common,
    ...session,
    stream: false,
    usage: { include: true },
    provider: openRouterRouting(only),
  };
};

const toolCallDeltas = (
  toolCalls: readonly (typeof WireToolCallDelta.Type)[] | null | undefined,
): readonly LlmToolCallDelta[] =>
  (toolCalls ?? []).map((item) => ({
    index: item.index ?? 0,
    id: item.id ?? undefined,
    name: item.function?.name ?? undefined,
    argumentsDelta: item.function?.arguments ?? undefined,
  }));

const makeSseDataParser = () => {
  const pending: string[] = [];
  const parser = Sse.makeParser((event) => {
    if (event._tag === "Event") pending.push(event.data);
  });
  return (chunk: string) => {
    const error = parser.feed(chunk);
    return error === undefined
      ? Effect.succeed(pending.splice(0))
      : Effect.fail(
          new ModelProviderError({ message: "model stream frame too large", cause: error }),
        );
  };
};

const sseData = <E>(text: Stream.Stream<string, E>) =>
  Stream.mapAccumEffect(text, makeSseDataParser, (feed, chunk) =>
    Effect.map(feed(chunk), (frames) => [feed, frames] as const),
  );

type StreamTrailer = {
  readonly finishReason: string | null;
  readonly generationId: string | undefined;
  readonly usage: LlmUsage | undefined;
};

const emptyTrailer: StreamTrailer = {
  finishReason: null,
  generationId: undefined,
  usage: undefined,
};

const foldStreamFrame =
  (price: ModelPrice | undefined, keepGenerationId: boolean) =>
  (
    trailer: StreamTrailer,
    data: string,
  ): Effect.Effect<readonly [StreamTrailer, readonly ModelStreamPart[]], ModelProviderError> =>
    Effect.gen(function* () {
      if (data.length === 0 || data === "[DONE]") {
        return [trailer, []] as const;
      }
      const chunk = yield* decodeWireStreamChunk(data).pipe(
        Effect.mapError(
          (error) =>
            new ModelProviderError({
              message: "model provider sent a malformed stream frame",
              issue: error.issue,
            }),
        ),
      );
      const choice = chunk.choices?.[0];
      if (chunk.error != null || choice?.finish_reason === "error") {
        return yield* new ModelProviderError({ message: "model provider failed while streaming" });
      }
      const next: StreamTrailer = {
        finishReason: choice?.finish_reason ?? trailer.finishReason,
        generationId: keepGenerationId ? (chunk.id ?? trailer.generationId) : undefined,
        usage: usageFrom(chunk.usage, price) ?? trailer.usage,
      };
      const parts: ModelStreamPart[] = [];
      // OpenRouter streams reasoning as `reasoning`; OpenAI-compatible providers use `reasoning_content`.
      const reasoning = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content;
      if (reasoning !== undefined && reasoning !== null && reasoning.length > 0) {
        parts.push({ type: "reasoning", text: reasoning });
      }
      const content = choice?.delta?.content;
      if (content !== undefined && content !== null && content.length > 0) {
        parts.push({ type: "token", text: content });
      }
      for (const delta of toolCallDeltas(choice?.delta?.tool_calls)) {
        parts.push({ type: "tool_call_delta", delta });
      }
      return [next, parts] as const;
    });

const finishPart = (trailer: StreamTrailer): readonly ModelStreamPart[] => [
  {
    type: "finish",
    finishReason: trailer.finishReason,
    generationId: trailer.generationId,
    usage: trailer.usage,
  },
];

const requireFinishReason = (part: ModelStreamPart) =>
  part.type === "finish" && (part.finishReason === null || part.finishReason.length === 0)
    ? Effect.fail(new ModelProviderError({ message: "model stream ended without a finish reason" }))
    : Effect.succeed(part);

export const parseChatStream = (
  response: HttpClientResponse.HttpClientResponse,
  price?: ModelPrice,
  keepGenerationId = true,
): Stream.Stream<ModelStreamPart, ModelProviderError> =>
  response.stream.pipe(
    Stream.mapError((cause) => new ModelProviderError({ message: "model stream failed", cause })),
    Stream.timeoutOrElse({
      duration: streamChunkTimeoutMs,
      orElse: () => Stream.fail(new ModelProviderError({ message: "model stream stalled" })),
    }),
    Stream.decodeText(),
    sseData,
    Stream.mapAccumEffect(() => emptyTrailer, foldStreamFrame(price, keepGenerationId), {
      onHalt: finishPart,
    }),
    Stream.mapEffect(requireFinishReason),
  );

const makeLanguageModel = Effect.gen(function* () {
  const config = yield* AppConfig;
  const client = yield* HttpClient.HttpClient;

  const openChat = (provider: Provider, body: unknown) =>
    Effect.gen(function* () {
      const apiKey = optionalRedactedValue(provider.apiKey);
      if (apiKey === undefined && provider.kind === "openrouter") {
        return yield* new ModelProviderError({ message: "OpenRouter API key is not configured" });
      }
      return yield* sendToProvider(
        client,
        `model provider ${provider.name}`,
        `${provider.url.replace(/\/$/, "")}/chat/completions`,
        apiKey,
        body,
      );
    });

  const streamChat = (input: StreamChatInput) => {
    const target = resolveModel(config, input.model);
    return Stream.unwrap(
      Effect.map(
        openChat(
          target.provider,
          streamRequestBody(target.provider, target.model, input, target.only),
        ),
        (response) =>
          parseChatStream(response, target.price, target.provider.kind === "openrouter"),
      ),
    );
  };

  const complete = (input: CompleteInput) =>
    Effect.gen(function* () {
      const target = resolveModel(config, input.model, input.requestProfile);
      const response = yield* openChat(
        target.provider,
        completionRequestBody(input, target.provider, target.model, target.only),
      );
      const payload = yield* response.json.pipe(
        Effect.mapError(
          (cause) =>
            new ModelProviderError({
              message: "model provider returned an unreadable completion",
              cause,
              transient: true,
            }),
        ),
      );
      const completion = yield* decodeWireCompletion(payload).pipe(
        Effect.mapError(
          (error) =>
            new ModelProviderError({
              message: "model provider returned a malformed completion",
              issue: error.issue,
            }),
        ),
      );
      const first = completion.choices?.[0];
      return {
        text: first?.message?.content ?? "",
        finishReason: first?.finish_reason ?? null,
        generationId:
          target.provider.kind === "openrouter" ? (completion.id ?? undefined) : undefined,
        usage: usageFrom(completion.usage, target.price),
      } satisfies ModelCompletion;
    }).pipe(Effect.retry(providerRetry));

  return { streamChat, complete } satisfies LanguageModelShape;
});

export const LanguageModelLive = Layer.effect(LanguageModel, makeLanguageModel);
