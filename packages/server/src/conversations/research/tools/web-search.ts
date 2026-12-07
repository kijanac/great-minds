import { causeFields, unlessInterrupted } from "@great-minds/domain";
import { Effect, Option, Schema } from "effect";

import { ModelProviderError, stripJsonFence } from "../../../platform/llm.ts";
import type { ParallelSearchResult } from "../../../platform/parallel.ts";
import { researchTool, type ResearchContext, type ToolEnv, type ToolResult } from "../tool.ts";
import { logWarn } from "../../../platform/logging.ts";

export const webFactExtractionPrompt =
  "You extract FACTS from web search results for a research assistant whose analysis comes only from its own knowledge base, never from the web. You are given the user's question and a numbered list of web results. For each result, return the empirical facts it states — and only facts.\n\n" +
  "KEEP (facts): concrete events, dates, counts, named people and organizations, official acts and labels, and direct accounts of what someone concretely said or did. Preserve the source's own wording — do not soften, neutralize, or editorialize it. Extract only what the result actually states; never infer, generalize, or add.\n\n" +
  "DROP (analysis): the source's evaluation, interpretation, strategy, predictions, lessons, or conclusions. Anything about what an event MEANS or what SHOULD be done is not a fact.\n\n" +
  "DISCOURSE FACTS — statements of who-published-or-argued-what (e.g. 'Group X released a statement calling for Y', 'Outlet Z called the event a turning point'): include these ONLY when the user's question is about the discourse itself — how groups or sources framed, analyzed, or responded to the event. When the question asks you to analyze the event, omit them entirely.\n\n" +
  "If a result states no usable facts — pure commentary, or only discourse facts for a non-discourse question — return an empty list for it.\n\n" +
  'Return JSON of the form {"results": [{"index": <the result\'s number>, "facts": ["fact", ...]}]}. Include an entry for every result; use an empty facts list when there is nothing to extract.';

const WebFactExtraction = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({ index: Schema.Number, facts: Schema.Array(Schema.String) }),
  ),
});

type WebSearchArgs = {
  readonly objective: string;
  readonly queries: readonly string[];
  readonly after_date?: string;
};

const label = ({ queries }: WebSearchArgs) => queries.join("; ");

const pending = (args: WebSearchArgs) =>
  ({ type: "search", query: label(args), scope: "web", title: null }) as const;

const extractWebFacts = (
  env: ToolEnv,
  context: ResearchContext,
  query: string,
  results: readonly ParallelSearchResult[],
) =>
  Effect.gen(function* () {
    const numbered = results.map((result, index) => {
      const content = result.excerpts.join(" ");
      return `[${index + 1}] ${result.title}\n${result.url}\n${content}`;
    });
    const completion = yield* env.languageModel.complete({
      model: env.config.extractModel,
      temperature: Option.getOrUndefined(env.config.extractTemperature),
      reasoningEffort: Option.getOrUndefined(env.config.extractReasoningEffort),
      responseFormat: "json_object",
      messages: [
        { role: "system", content: webFactExtractionPrompt },
        {
          role: "user",
          content: `USER QUESTION: ${context.question}\n\nWEB RESULTS:\n\n${numbered.join("\n\n")}`,
        },
      ],
    });
    context.costUsd += completion.usage?.cost ?? 0;
    const parsed = yield* Schema.decodeEffect(Schema.fromJsonString(WebFactExtraction))(
      stripJsonFence(completion.text),
    ).pipe(
      Effect.mapError(
        (error) =>
          new ModelProviderError({
            message: "Invalid web fact extraction response",
            issue: error.issue,
          }),
      ),
    );
    return new Map<number, readonly string[]>(
      parsed.results.map((item) => [item.index, item.facts]),
    );
  }).pipe(
    Effect.catchCause(
      unlessInterrupted((cause) =>
        logWarn("query.web_extract_failed", {
          correlation_id: context.correlationId,
          query,
          ...causeFields(cause),
        }).pipe(Effect.as(undefined)),
      ),
    ),
  );

export const webSearchTool = researchTool({
  name: "web_search",
  description:
    "Search the open web for facts the knowledge base does not contain — recent events, dates, figures, names. Use ONLY after the knowledge base has come up empty on a factual point; the knowledge base remains the source for analysis and interpretation. Results are EXTERNAL: cite them as [title](url) and make clear they are from the web, not the knowledge base.",
  args: Schema.Struct({
    objective: Schema.NonEmptyString.annotate({
      description:
        "One or two sentences naming the facts to find and any time period, written as a search goal. Do not paste the user's message.",
    }),
    queries: Schema.Array(Schema.NonEmptyString)
      .check(Schema.isMinLength(1), Schema.isMaxLength(3))
      .annotate({ description: "One to three short keyword queries, three to six words each" }),
    after_date: Schema.optionalKey(
      Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)).annotate({
        description: "Only pages published on or after this date (YYYY-MM-DD), for recent events",
      }),
    ),
  }),
  available: (vault) => vault.webSearch,
  pending,
  run: (env, context, args) =>
    Effect.gen(function* () {
      const query = label(args);
      const source = yield* env.sources.resolve(context.vaultId, pending(args));
      return yield* Effect.gen(function* () {
        const results = yield* env.parallel.search({
          objective: args.objective,
          queries: args.queries,
          ...(args.after_date === undefined ? {} : { afterDate: args.after_date }),
          sessionId: context.correlationId,
        });
        const found = source.type === "search" ? { ...source, results: results.length } : source;
        if (results.length === 0) {
          return {
            content: `No web results for '${query}'.`,
            source: found,
          } satisfies ToolResult;
        }
        const facts = yield* extractWebFacts(env, context, query, results);
        if (facts === undefined) {
          return {
            content: `Web results for '${query}' could not be distilled to facts this call; rely on the knowledge base.`,
            source: found,
          } satisfies ToolResult;
        }
        const blocks = results.map((result, index) => {
          const extracted = facts.get(index + 1) ?? [];
          const body =
            extracted.length > 0
              ? extracted.map((fact) => `- ${fact}`).join("\n")
              : "(no extractable facts)";
          const published = result.publishDate === null ? "" : ` (published ${result.publishDate})`;
          return `### ${result.title}${published}\n${result.url}\n${body}`;
        });
        return {
          content:
            `Web FACTS for '${query}' — EXTERNAL, not from the knowledge base. These are facts only; the analysis is yours, from the knowledge base. Cite a fact's source as [title](url):\n\n` +
            blocks.join("\n\n"),
          source: found,
        } satisfies ToolResult;
      }).pipe(
        Effect.catchCause(
          unlessInterrupted((cause) =>
            logWarn("query.web_search_failed", {
              correlation_id: context.correlationId,
              query,
              ...causeFields(cause),
            }).pipe(
              Effect.as({
                content: `Web search failed for '${query}'. Rely on the knowledge base or rephrase.`,
                source,
              } satisfies ToolResult),
            ),
          ),
        ),
      );
    }),
});
