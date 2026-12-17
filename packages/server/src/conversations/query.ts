import { randomUUID } from "node:crypto";

import { AccountDatabase, VaultFiles } from "@great-minds/database";
import {
  BadRequest,
  causeFields,
  type DraftHintResponse,
  type OriginScope,
  type QueryMode,
  type QuerySourceData,
  ServiceUnavailable,
  unlessInterrupted,
  type Uuid,
} from "@great-minds/domain";
import { Cause, Clock, Context, DateTime, Effect, Layer, Option, Stream } from "effect";

import { AppConfig, missingModelKey, notConfiguredDetail } from "../platform/config.ts";
import { promptContentHash } from "../platform/crypto.ts";
import type { ProviderFailure } from "../platform/llm.ts";
import { CostLookupService, recordPrompt } from "../platform/llm-costs.ts";
import { LanguageModel, type LlmMessage } from "../platform/llm.ts";
import { ParallelSearchService } from "../platform/parallel.ts";
import { makePromptLoader } from "../vaults/prompts.ts";
import { recordGeneration, settleCosts } from "./research/costs.ts";
import { makeSources } from "./research/sources.ts";
import { CitationRenderer } from "./research/citation-renderer.ts";
import { emptyRegistry, indexedCitations, shownPassages } from "./research/citations.ts";
import { askBudget, planAskContext, recapTextBytes } from "./research/compaction.ts";
import { quotationCounts } from "./research/quotations.ts";
import { documentLabels } from "./research/labels.ts";
import type { QueryExecutionState, QueryPreparedToolCall } from "./research/state.ts";
import type { ToolEnv, ToolResult } from "./research/tool.ts";
import {
  answerDirective,
  answerNudge,
  answerToolName,
  jsonArguments,
  maxAnswerNudges,
  maxResearchNudges,
  researchNudge,
  prepareTool,
  toolDefinitions,
} from "./research/tools.ts";
import { readDocument } from "./research/tools/read-document.ts";
import { SearchService } from "../library/search.ts";
import { ContentStorage } from "../platform/storage.ts";
import {
  readVaultConfig,
  type VaultConfigFile,
  type VaultConfigMalformed,
} from "../vaults/vault-config.ts";
import { countLiveArticles } from "../library/wiki-articles.ts";
import { countSources } from "../sources/source-query.ts";
import { logInfo, logWarn, logError } from "../platform/logging.ts";

export { QueryExecutionState, QueryPreparedToolCall } from "./research/state.ts";

type QueryModelAttemptResult =
  | { readonly kind: "retryable" }
  | { readonly kind: "continue" }
  | { readonly kind: "done" }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "tool_calls"; readonly toolCalls: readonly QueryPreparedToolCall[] };

export type QueryInput = {
  readonly replyId: Uuid;
  readonly question: string;
  readonly typedQuestion: string;
  readonly mode: QueryMode;
  readonly vaultLabel: string;
  readonly originPath: string | undefined;
  readonly originScope: OriginScope;
  readonly originPassages?: QueryExecutionState["originPassages"];
};

type QueryServiceShape = {
  readonly prepareExecution: (
    userId: Uuid,
    vaultId: Uuid,
    input: QueryInput,
    prior: readonly LlmMessage[],
  ) => Effect.Effect<QueryExecutionState, VaultConfigMalformed>;
  readonly modelAttempt: (
    state: QueryExecutionState,
    onToken: (text: string) => Effect.Effect<void>,
  ) => Effect.Effect<QueryModelAttemptResult>;
  readonly runTool: (
    state: QueryExecutionState,
    toolCall: QueryPreparedToolCall,
  ) => Effect.Effect<QuerySourceData | undefined, ProviderFailure>;
  readonly finalizeExecution: (state: QueryExecutionState) => Effect.Effect<void>;
  readonly draftHint: (
    userId: Uuid,
    description: string,
  ) => Effect.Effect<DraftHintResponse, BadRequest | ServiceUnavailable>;
};

export class QueryService extends Context.Service<QueryService, QueryServiceShape>()(
  "@great-minds/server/QueryService",
) {}

type ToolCallState = {
  readonly id: string;
  readonly name: string;
  readonly arguments: string;
};

type ModelRoundState = {
  content: string;
  rendered: string;
  reasoning: string;
  finishReason: string | null;
  readonly toolCalls: Map<number, ToolCallState>;
};

export const sanitizedStreamError = "Something went wrong while answering. Try again in a minute.";
export const truncatedAnswerError =
  "The answer was cut off at the model's length limit. Try again, or ask a narrower question.";
const contextLimitError =
  "This reply couldn't fit in the model's context. Your conversation is saved. Try a narrower question or start a new conversation.";
const recapError =
  "Ask couldn't condense the earlier context for this reply. Your conversation is saved. You can try again or start a new conversation.";

export const retrievalCore = `You answer questions over a knowledge base by researching its documents with tools, then writing a cited answer. Work in four stages — each stage tells you which tool to reach for. Don't jump straight to whole-base search.

STAGE 1 — ORIENT. Get the lay of the land before hunting for passages.
- list_articles(contains, sort=central|recent|alpha): browse the rendered wiki articles — a synthesized encyclopedia, most-linked first. For any question about a concept, person, work, or term, START here to find the canonical article and its real path instead of guessing one.
- query_documents(tags, author, genre, date): when the question names a structured attribute of raw sources (an author, tag, genre, or date range), filter by it. Do NOT approximate a metadata filter with search_content.
If orientation finds nothing on the subject, the base likely doesn't cover it — see GROUNDING.

STAGE 2 — LOCATE. Find the passages that answer the question.
- search_content(query): hybrid search across the WHOLE base (raw + wiki). Your default only when you do not yet know which document to look in.
- search_in_document(path, query): hybrid search scoped to ONE document. The moment you know which document matters (from Stage 1, a citation, or a search hit), use this to jump to the relevant passages. ALWAYS prefer it over reading a long document from the top.
- linked_articles(path): a wiki article's outgoing/incoming citation links — follow the base's own connections to related articles and sources.

STAGE 3 — READ. Pull the exact text you will cite. Use only paths returned by earlier stages — never a path typed from memory.
- read_document(path): read a document. A large document returns a heading OUTLINE, not its text. If read_document returns an outline, your NEXT call MUST be search_in_document(path, query) to locate the relevant section — do NOT expand_context from the start of the document.
- expand_context(path, start, end): expand_context NEVER comes first. It reads a range of passages you have ALREADY located via a search hit or a specific outline section. If you are about to call it without a prior locating call, stop and call search_in_document first.

STAGE 4 — VERIFY & ANSWER. Re-read the strongest passages, then call answer. Every message before that is private working; after it, write the answer. Open with the answer itself — no preamble about your process. Cite the source behind each claim by the handle of the passage that supports it, as the tools show it (e.g. P3k9a.19); the server writes the link. One handle per passage: to support a claim with several passages, give several handles. If sources are thin or conflict, say so.

GROUNDING (non-negotiable):
- Ground every substantive claim in the retrieved texts and cite them.
- If the base does not cover the subject, say so plainly. Label anything you add from your own knowledge as such.

AVOID THESE HABITS:
- Reading a long document from the top (outline, then the first chunks) instead of search_in_document(path, query).
- Guessing or typing a document path — only use paths a tool returned.
- Defaulting to whole-base search_content when you already know the target document — search_in_document is faster and more precise.
- Presenting your own knowledge as if it came from the knowledge base.
- Stopping at the first hit — orient and follow links before concluding the base is silent.

Knowledge base:
{identity}`;

const lengthCues = {
  btw: "\n\n(Keep the answer brief: one or two short paragraphs.)",
  query: "\n\n(Match the length to what this question needs; when in doubt, be shorter.)",
} as const;

export const webSearchGuidance =
  "WEB SEARCH: Use web_search only for facts about reality the knowledge base lacks — what happened, when, who, how many. The analysis is always yours, drawn from this knowledge base's framework applied to those facts; never take your interpretation, lessons, or strategic conclusions from a web source — not even with attribution. You may report what an outside source claims only when the question is itself about those claims (e.g. \"how did different groups read this event\"); otherwise do not repeat or lean on another author's analysis. Exhaust the knowledge base first. Cite web facts as [title](url).";

export const draftHintSystem =
  "You translate a user's free-form description of their knowledge base " +
  "into a one-paragraph editorial steer for an LLM that decides how to " +
  "frame canonical wiki topics. The steer should describe what kinds of " +
  "framings to prefer (e.g. event-centric vs biographical, debate-centric " +
  "vs descriptive) given the user's domain. Keep it 2–4 sentences, " +
  "concrete, and actionable. Do not include preamble, headings, or " +
  "quotation marks — return only the steer text.";

export const QueryServiceLive = Layer.effect(
  QueryService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const account = yield* AccountDatabase;
    const storage = yield* ContentStorage;
    const loadPrompt = yield* makePromptLoader;
    const languageModel = yield* LanguageModel;
    const search = yield* SearchService;
    const costs = yield* CostLookupService;
    const parallel = yield* ParallelSearchService;
    const appConfig = yield* AppConfig;

    const vaultConfig = (vaultId: Uuid) => readVaultConfig(storage, vaultId);

    const env: ToolEnv = {
      vaultFiles,
      storage,
      search,
      parallel,
      languageModel,
      config: appConfig,
      sources: makeSources(vaultFiles),
      vaultConfig,
    };

    const buildIdentity = (vaultId: Uuid, label: string, vaultConfig: VaultConfigFile) =>
      Effect.gen(function* () {
        const db = vaultFiles.vault(vaultId);
        const [wikiCount, rawCount] = yield* Effect.all([countLiveArticles(db), countSources(db)], {
          concurrency: "unbounded",
        });
        const focus = vaultConfig.thematicHint.trim() || "(no editorial focus set)";
        return (
          `### ${label}\n` +
          `Focus: ${focus}\n` +
          `Coverage: ${wikiCount} wiki article${wikiCount === 1 ? "" : "s"}, ` +
          `${rawCount} raw source${rawCount === 1 ? "" : "s"}.`
        );
      });

    const buildSystemPrompt = (
      vaultId: Uuid,
      label: string,
      vaultConfig: VaultConfigFile,
      mode: QueryMode,
      webSearchEnabled: boolean,
    ) =>
      Effect.gen(function* () {
        const [identity, queryPrompt, btwPrompt] = yield* Effect.all(
          [
            buildIdentity(vaultId, label, vaultConfig),
            loadPrompt(vaultId, "query"),
            mode === "btw" ? loadPrompt(vaultId, "query_btw") : Effect.succeed(null),
          ],
          { concurrency: "unbounded" },
        );
        const today = (yield* DateTime.nowAsDate).toISOString().slice(0, 10);
        let prompt = retrievalCore.replace("{identity}", identity);
        prompt += `\n\nToday's date is ${today} (UTC).`;
        prompt += "\n\n" + queryPrompt;
        const instructions = vaultConfig.guidance.trim();
        if (instructions.length > 0) {
          prompt += "\n\nGuidance from the owner of this knowledge base:\n" + instructions;
        }
        if (webSearchEnabled) {
          prompt += "\n\n" + webSearchGuidance;
        }
        if (btwPrompt !== null) {
          prompt += "\n\n" + btwPrompt;
        }
        return prompt;
      });

    // The loop's own instructions go to one request only; the stored conversation keeps the
    // user's questions, research tool calls and answers.
    const roundInstruction = (context: QueryExecutionState) =>
      context.phase === "research"
        ? context.nudges > 0
          ? researchNudge
          : undefined
        : context.nudges > 0
          ? answerNudge
          : answerDirective;

    const requestTail = (context: QueryExecutionState): readonly LlmMessage[] => {
      const instruction = roundInstruction(context);
      const call = context.phase === "answer" ? context.answerCall : null;
      if (call === null)
        return instruction === undefined ? [] : [{ role: "user", content: instruction }];
      return [
        {
          role: "assistant",
          content: null,
          ...(call.reasoning.length === 0 ? {} : { reasoning_content: call.reasoning }),
          tool_calls: [
            { id: call.id, type: "function", function: { name: answerToolName, arguments: "{}" } },
          ],
        },
        { role: "tool", tool_call_id: call.id, content: answerDirective },
        ...(context.nudges > 0 ? [{ role: "user" as const, content: answerNudge }] : []),
      ];
    };

    const runModelRound = (
      context: QueryExecutionState,
      model: string,
      work: Extract<ReturnType<typeof planAskContext>, { kind: "ready" }>,
      onToken: (text: string) => Effect.Effect<void>,
    ) =>
      Effect.gen(function* () {
        const state: ModelRoundState = {
          content: "",
          rendered: "",
          reasoning: "",
          finishReason: null,
          toolCalls: new Map(),
        };
        const renderer =
          context.phase === "answer"
            ? new CitationRenderer(
                yield* indexedCitations(
                  vaultFiles.vault(context.vaultId),
                  context.citations,
                  work.verbatim,
                ),
              )
            : null;
        yield* languageModel
          .streamChat({
            model,
            messages: work.messages,
            tools: context.tools,
            // The answer round keeps the tools and uses "auto", not "none": serving stacks drop the
            // tool definitions for "none", which come first in the prompt, so the round could not
            // reuse the research rounds' prompt cache (measured on BaseTen GLM 5.3, 2026-12-13).
            toolChoice: context.phase === "research" ? "required" : "auto",
            sessionId: context.correlationId,
            temperature: Option.getOrUndefined(appConfig.queryTemperature),
            reasoningEffort: Option.getOrUndefined(appConfig.queryReasoningEffort),
          })
          .pipe(
            Stream.runForEach((part) => {
              if (part.type === "token") {
                state.content += part.text;
                if (renderer === null) return Effect.void;
                const shown = renderer.push(part.text);
                state.rendered += shown;
                return shown.length === 0 ? Effect.void : onToken(shown);
              }
              if (part.type === "reasoning") {
                state.reasoning += part.text;
                return Effect.void;
              }
              if (part.type === "tool_call_delta") {
                const current = state.toolCalls.get(part.delta.index) ?? {
                  id: "",
                  name: "",
                  arguments: "",
                };
                state.toolCalls.set(part.delta.index, {
                  id: part.delta.id ?? current.id,
                  name: part.delta.name ?? current.name,
                  arguments: current.arguments + (part.delta.argumentsDelta ?? ""),
                });
                return Effect.void;
              }
              state.finishReason = part.finishReason;
              recordGeneration(context, model, part);
              return logInfo("query.stream_round_usage", {
                correlation_id: context.correlationId,
                model,
                round: context.trace.llmRounds,
                prompt_tokens: part.usage?.promptTokens,
                cached_tokens: part.usage?.cachedTokens,
                cache_write_tokens: part.usage?.cacheWriteTokens,
                completion_tokens: part.usage?.completionTokens,
                cost_usd: part.usage?.cost,
              });
            }),
          );
        if (renderer !== null) {
          const rest = renderer.end();
          state.rendered += rest;
          if (rest.length > 0) yield* onToken(rest);
          if (renderer.repaired || renderer.rejected)
            yield* logInfo("query.citations_adjusted", {
              correlation_id: context.correlationId,
              model,
              repaired: renderer.repaired,
              rejected: renderer.rejected,
            });
        }
        return state;
      });

    const modelRoundFailed = (
      context: QueryExecutionState,
      model: string,
      error: ProviderFailure,
    ): Effect.Effect<QueryModelAttemptResult> =>
      Effect.gen(function* () {
        const transient = error._tag === "ProviderRateLimited" || error.transient === true;
        const fields = {
          correlation_id: context.correlationId,
          model,
          ...causeFields(Cause.fail(error)),
        };
        yield* transient
          ? logWarn("query.stream_retryable", fields)
          : logError("query.stream_failed", fields);
        if (!transient || context.modelIndex + 1 >= context.models.length)
          return { kind: "failed", error: sanitizedStreamError };
        context.modelIndex += 1;
        return { kind: "retryable" };
      });

    const runRecap = (
      context: QueryExecutionState,
      model: string,
      plan: Extract<ReturnType<typeof planAskContext>, { kind: "recap" }>,
      maxTokens: number,
    ): Effect.Effect<QueryModelAttemptResult> =>
      Effect.gen(function* () {
        let text: string | undefined = "";
        let finishReason: string | null = null;
        let requestedTool = false;
        const result = yield* Effect.result(
          languageModel
            .streamChat({
              model,
              messages: plan.messages,
              tools: [],
              toolChoice: "auto",
              maxTokens,
              sessionId: context.correlationId,
            })
            .pipe(
              Stream.runForEach((part) =>
                Effect.sync(() => {
                  if (part.type === "token" && text !== undefined) {
                    text += part.text;
                    if (Buffer.byteLength(text) > recapTextBytes) text = undefined;
                  } else if (part.type === "tool_call_delta") requestedTool = true;
                  else if (part.type === "finish") {
                    finishReason = part.finishReason;
                    recordGeneration(context, model, part);
                  }
                }),
              ),
            ),
        );
        if (
          result._tag === "Success" &&
          finishReason === "stop" &&
          !requestedTool &&
          text !== undefined &&
          plan.accept(text)
        ) {
          yield* logInfo("query.context_compacted", {
            correlation_id: context.correlationId,
            model,
          });
          return { kind: "continue" };
        }
        yield* logWarn("query.context_compaction_failed", {
          correlation_id: context.correlationId,
          model,
          finish_reason: finishReason,
          provider_error: result._tag === "Failure" ? result.failure._tag : undefined,
        });
        return { kind: "failed", error: recapError };
      });

    const executeModelAttempt = (
      context: QueryExecutionState,
      onToken: (text: string) => Effect.Effect<void>,
    ): Effect.Effect<QueryModelAttemptResult> =>
      Effect.gen(function* () {
        const model = context.models[context.modelIndex];
        if (model === undefined)
          return { kind: "failed", error: sanitizedStreamError } satisfies QueryModelAttemptResult;
        const { input, output } = askBudget(appConfig, model);
        const work = planAskContext(context, requestTail(context), input);
        context.selectedModel = model;
        if (work.kind === "too-large") return { kind: "failed", error: contextLimitError };
        if (work.kind === "recap") return yield* runRecap(context, model, work, output);
        context.trace.llmRounds += 1;
        yield* logInfo("query.stream_tool_round_start", {
          correlation_id: context.correlationId,
          model,
          round: context.trace.llmRounds,
        });
        const round = yield* Effect.result(
          runModelRound(context, model, work, onToken).pipe(
            Effect.tapDefect((defect) =>
              logError("query.stream_failed", {
                correlation_id: context.correlationId,
                model,
                ...causeFields(Cause.die(defect)),
              }),
            ),
          ),
        );
        if (round._tag === "Failure") {
          return yield* modelRoundFailed(context, model, round.failure);
        }
        const roundState = round.success;
        if (context.phase === "answer") {
          // The answer instruction says to write; any tool calls the model makes anyway are
          // dropped, and the text (if any) is the answer.
          if (roundState.toolCalls.size > 0)
            yield* logWarn("query.answer_round_tool_call_ignored", {
              correlation_id: context.correlationId,
              model,
              tool_calls: roundState.toolCalls.size,
            });
          if (roundState.finishReason === "length")
            return {
              kind: "failed",
              error: truncatedAnswerError,
            } satisfies QueryModelAttemptResult;
          if (roundState.content.length === 0) {
            if (context.nudges >= maxAnswerNudges)
              return {
                kind: "failed",
                error: sanitizedStreamError,
              } satisfies QueryModelAttemptResult;
            context.nudges += 1;
            return { kind: "continue" } satisfies QueryModelAttemptResult;
          }
          const counts = quotationCounts(
            roundState.content,
            work.verbatim.flatMap((message) =>
              message.role !== "system" && typeof message.content === "string"
                ? [message.content]
                : [],
            ),
          );
          if (counts.checked > 0)
            yield* logInfo("query.quotations_checked", {
              correlation_id: context.correlationId,
              model,
              ...counts,
            });
          context.messages.push({
            role: "assistant",
            content: roundState.rendered,
            ...(roundState.reasoning.length === 0
              ? {}
              : { reasoning_content: roundState.reasoning }),
          });
          return { kind: "done" } satisfies QueryModelAttemptResult;
        }
        if (roundState.toolCalls.size === 0) {
          // tool_choice "required" should prevent this; a provider that ignores it ends the
          // round with text. The text is dropped, never shown or stored. The model is asked to
          // call a tool and decides itself whether research is done; after maxResearchNudges
          // in a row the reply moves on to the answer with what it has.
          yield* logWarn("query.research_round_without_tool", {
            correlation_id: context.correlationId,
            model,
            finish_reason: roundState.finishReason,
            nudges: context.nudges,
          });
          if (context.nudges < maxResearchNudges) context.nudges += 1;
          else {
            context.phase = "answer";
            context.nudges = 0;
          }
          return { kind: "continue" } satisfies QueryModelAttemptResult;
        }
        context.nudges = 0;
        {
          const calls = [...roundState.toolCalls.entries()]
            .sort(([left], [right]) => left - right)
            .map(([, toolCall]) => toolCall);
          // `answer` ends research; it is a signal to the loop, not part of the conversation.
          const rawToolCalls = calls.filter((toolCall) => toolCall.name !== answerToolName);
          if (rawToolCalls.length < calls.length) context.phase = "answer";
          if (rawToolCalls.length === 0) {
            const call = calls[0]!;
            context.answerCall = { id: call.id, reasoning: roundState.reasoning };
            return { kind: "continue" } satisfies QueryModelAttemptResult;
          }
          const toolCalls = yield* Effect.forEach(rawToolCalls, (toolCall) =>
            Effect.map(Effect.option(prepareTool(toolCall)), (tool): QueryPreparedToolCall => ({
              ...toolCall,
              ...(Option.isSome(tool) ? { pendingSource: tool.value.pending } : {}),
            })),
          );
          context.messages.push({
            role: "assistant",
            content: roundState.content.length === 0 ? null : roundState.content,
            ...(roundState.reasoning.length === 0
              ? {}
              : { reasoning_content: roundState.reasoning }),
            tool_calls: rawToolCalls.map((toolCall) => ({
              id: toolCall.id,
              type: "function",
              function: {
                name: toolCall.name,
                arguments: Option.isSome(jsonArguments(toolCall.arguments))
                  ? toolCall.arguments
                  : "{}",
              },
            })),
          });
          return {
            kind: "tool_calls",
            toolCalls,
          } satisfies QueryModelAttemptResult;
        }
      });

    const executeTool = (context: QueryExecutionState, toolCall: QueryPreparedToolCall) =>
      Effect.gen(function* () {
        context.trace.toolCalls += 1;
        const result = yield* Effect.flatMap(prepareTool(toolCall), (tool) =>
          tool.run(env, context),
        ).pipe(
          Effect.catchTag("ToolMiss", (error) =>
            Effect.succeed<ToolResult>({ content: error.message }),
          ),
          Effect.tapCause(
            unlessInterrupted((cause) =>
              logError("query.stream_failed", {
                correlation_id: context.correlationId,
                model: context.selectedModel,
                ...causeFields(cause),
              }),
            ),
          ),
        );
        context.messages.push({
          role: "tool",
          tool_call_id: toolCall.id,
          content: result.content,
        });
        if (result.source?.type === "article") context.trace.articlesRead += 1;
        else if (result.source?.type === "raw") context.trace.sourcesRead += 1;
        else if (result.source?.type === "search") context.trace.searches += 1;
        return result.source;
      });

    const buildOriginMessages = (
      context: QueryExecutionState,
      originPath: string,
      originScope: OriginScope,
    ) =>
      Effect.gen(function* () {
        const content = yield* readDocument(env, context, originPath, originScope, false).pipe(
          Effect.map((result) => result.content),
          Effect.catchTag("ToolMiss", (error) => Effect.succeed(error.message)),
        );
        const toolCallId = `origin-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
        return [
          {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: toolCallId,
                type: "function",
                function: {
                  name: "read_document",
                  arguments: JSON.stringify({ path: originPath }),
                },
              },
            ],
          },
          {
            role: "tool",
            tool_call_id: toolCallId,
            content,
          },
        ] satisfies LlmMessage[];
      });

    const setupContext = (
      userId: Uuid,
      vaultId: Uuid,
      input: QueryInput,
      correlationId: string,
      startedAt: number,
      prior: readonly LlmMessage[],
    ) =>
      Effect.gen(function* () {
        const vaultLabel = input.vaultLabel;
        const config = yield* vaultConfig(vaultId);
        const webSearchEnabled = config.webSearch && parallel.hasApiKey;
        const systemPrompt = yield* buildSystemPrompt(
          vaultId,
          vaultLabel,
          config,
          input.mode,
          webSearchEnabled,
        );
        const systemPromptHash = promptContentHash(systemPrompt);
        yield* recordPrompt(vaultFiles.vault(vaultId), systemPromptHash, systemPrompt);
        const context: QueryExecutionState = {
          userId,
          vaultId,
          question: input.question,
          typedQuestion: input.typedQuestion,
          vaultLabel,
          mode: input.mode,
          correlationId,
          tools: toolDefinitions({
            fields: config.enrichedFields,
            webSearch: webSearchEnabled,
          }),
          phase: "research",
          nudges: 0,
          answerCall: null,
          citations: emptyRegistry(),
          turnStart: 1 + prior.length,
          originPassages: input.originPassages,
          webSearchEnabled,
          trace: {
            articlesRead: 0,
            sourcesRead: 0,
            searches: 0,
            llmRounds: 0,
            toolCalls: 0,
          },
          replyId: input.replyId,
          charges: [],
          systemPromptHash,
          selectedModel: null,
          models: [
            appConfig.queryModel,
            ...appConfig.queryFallbackModels.filter((model) => model !== appConfig.queryModel),
          ],
          modelIndex: 0,
          startedAt,
          messages: [{ role: "system", content: systemPrompt }],
        };
        const messages = context.messages;
        if (prior.length === 0 && input.originPath !== undefined && input.originPath.length > 0) {
          messages.push(
            ...(yield* buildOriginMessages(context, input.originPath, input.originScope)),
          );
        }
        messages.push(...prior);
        messages.push({ role: "user", content: input.question + lengthCues[input.mode] });
        const shown = shownPassages(prior);
        if (shown.size) {
          const labels = yield* documentLabels(env, context, [...shown.keys()]).pipe(
            Effect.orElseSucceed(() => new Map()),
          );
          for (const doc of shown.values()) {
            const label = labels.get(doc.path);
            if (label) context.citations.documents.push({ ...doc, title: label.title });
          }
        }
        return context;
      });

    const finalize = (context: QueryExecutionState) =>
      Effect.gen(function* () {
        const costUsd = yield* settleCosts({ account, costs }, context);
        yield* logInfo("query.stream_finalize", {
          correlation_id: context.correlationId,
          user_id: context.userId,
          vault_id: context.vaultId,
          mode: context.mode,
          model: context.selectedModel,
          web_search: context.webSearchEnabled,
          articles_read: context.trace.articlesRead,
          sources_read: context.trace.sourcesRead,
          searches: context.trace.searches,
          llm_rounds: context.trace.llmRounds,
          tool_calls: context.trace.toolCalls,
          cost_usd: Number(costUsd.toFixed(6)),
          duration_ms: (yield* Clock.currentTimeMillis) - context.startedAt,
        });
      });

    const prepareExecution = (
      userId: Uuid,
      vaultId: Uuid,
      input: QueryInput,
      prior: readonly LlmMessage[],
    ) =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const correlationId = `q-${randomUUID()}`;
        return yield* Effect.gen(function* () {
          const context = yield* setupContext(
            userId,
            vaultId,
            input,
            correlationId,
            startedAt,
            prior,
          );
          yield* logInfo("query.stream_start", {
            correlation_id: context.correlationId,
            user_id: userId,
            vault_id: vaultId,
            mode: context.mode,
            question_length: input.question.length,
            web_search: context.webSearchEnabled,
          });
          return context;
        }).pipe(
          Effect.tapCause(
            unlessInterrupted((cause) =>
              logError("query.stream_setup_failed", {
                correlation_id: correlationId,
                vault_id: vaultId,
                user_id: userId,
                ...causeFields(cause),
              }),
            ),
          ),
        );
      });

    return {
      prepareExecution,
      modelAttempt: executeModelAttempt,
      runTool: executeTool,
      finalizeExecution: (state) =>
        finalize(state).pipe(
          Effect.catchCause(
            unlessInterrupted((cause) =>
              logError("query.stream_finalize_failed", {
                correlation_id: state.correlationId,
                vault_id: state.vaultId,
                user_id: state.userId,
                ...causeFields(cause),
              }),
            ),
          ),
        ),
      draftHint: (_userId, description) =>
        Effect.gen(function* () {
          const missingKey = missingModelKey(appConfig, appConfig.queryModel);
          if (missingKey !== undefined) {
            return yield* new ServiceUnavailable({ detail: notConfiguredDetail(missingKey) });
          }
          const trimmed = description.trim();
          if (trimmed.length === 0) {
            return yield* new BadRequest({ detail: "description required" });
          }
          const completion = yield* languageModel
            .complete({
              model: appConfig.queryModel,
              temperature: Option.getOrUndefined(appConfig.queryTemperature),
              reasoningEffort: Option.getOrUndefined(appConfig.queryReasoningEffort),
              messages: [
                { role: "system", content: draftHintSystem },
                { role: "user", content: trimmed },
              ],
            })
            .pipe(
              Effect.mapError(
                () =>
                  new ServiceUnavailable({
                    detail: "The model provider is unavailable. Try again in a minute.",
                  }),
              ),
            );
          return { thematic_hint: completion.text } satisfies DraftHintResponse;
        }),
    } satisfies QueryServiceShape;
  }),
);
