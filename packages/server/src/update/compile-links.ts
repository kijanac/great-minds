import type { Uuid } from "@great-minds/domain";
import { Effect, Schema, Semaphore, Stream } from "effect";

import { Buffer } from "node:buffer";

import { append } from "../platform/collections.ts";
import type { ReasoningEffort } from "../platform/config.ts";
import { type AskFailed, type AskRunner, orNoted, type Progress } from "./compile-asks.ts";
import type { ProviderRateLimited } from "../platform/llm.ts";
import { contentHash } from "../platform/crypto.ts";
import type { ArticleContent } from "./compile-write.ts";
import { replyFormat } from "./compile-themes.ts";
import { type EmbeddingsService, searchQueryInput } from "../platform/embeddings.ts";
import { noFailures, sortedFailures } from "./failure-ledger.ts";
import { EMBEDDING_BATCH } from "../platform/policy.ts";

const CANDIDATES = 5;
const RRF_K = 60;

export const MentionList = Schema.Struct({
  mentions: Schema.Array(Schema.Struct({ phrase: Schema.String, about: Schema.String })),
});
export const Pick = Schema.Struct({ choice: Schema.Int });
export const Check = Schema.Struct({ verdict: Schema.Literals(["yes", "no"] as const) });

export const safeInteger = {
  type: "integer",
  minimum: Number.MIN_SAFE_INTEGER,
  maximum: Number.MAX_SAFE_INTEGER,
};

export const articleMentionsFormat = replyFormat("article_mentions", {
  type: "object",
  properties: {
    mentions: {
      type: "array",
      items: {
        type: "object",
        properties: { phrase: { type: "string" }, about: { type: "string" } },
        required: ["phrase", "about"],
        additionalProperties: true,
      },
    },
  },
  required: ["mentions"],
  additionalProperties: true,
});

export const linkPickFormat = replyFormat("link_pick", {
  type: "object",
  properties: { choice: safeInteger },
  required: ["choice"],
  additionalProperties: true,
});

export const linkCheckFormat = replyFormat("link_check", {
  type: "object",
  properties: { verdict: { type: "string", enum: ["yes", "no"] } },
  required: ["verdict"],
  additionalProperties: true,
});

export type LinkSettings = {
  readonly pickModel: string;
  readonly checkModel: string;
  readonly pickTemperature: number | undefined;
  readonly checkTemperature: number | undefined;
  readonly pickReasoningEffort: ReasoningEffort | undefined;
  readonly checkReasoningEffort: ReasoningEffort | undefined;
  readonly mentionPrompt: string;
  readonly pickPrompt: string;
  readonly checkPrompt: string;
  readonly embeddingModel: string;
  readonly concurrency: number;
  readonly embedConcurrency: number;
  readonly progress: Progress;
};

export type ArticleText = { readonly id: Uuid; readonly title: string; readonly body: string };

export type Link = { readonly phrase: string; readonly target: Uuid };

const proseOf = (body: string) =>
  body
    .replace(/\[\^\d+\]/g, "")
    .replace(/ {2,}/g, " ")
    .trim();

const headingFree = (text: string) => text.replace(/^#.*$/gm, (line) => " ".repeat(line.length));

const sentenceAround = (text: string, start: number, end: number) => {
  const left = Math.max(text.lastIndexOf(". ", start), text.lastIndexOf("\n", start));
  const ends = [text.indexOf(". ", end), text.indexOf("\n", end)].filter((at) => at !== -1);
  const right = ends.length === 0 ? text.length : Math.min(...ends) + 1;
  return text.slice(left + 1, right).trim();
};

const words = (text: string) =>
  (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 2);

const weighted = (tokens: readonly string[], idf: ReadonlyMap<string, number>) => {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  const weights = new Map<string, number>();
  for (const [token, count] of counts)
    weights.set(token, (1 + Math.log(count)) * (idf.get(token) ?? 0));
  const norm = Math.sqrt([...weights.values()].reduce((sum, value) => sum + value * value, 0)) || 1;
  for (const [token, value] of weights) weights.set(token, value / norm);
  return weights;
};

const normalized = (vector: readonly number[]) => {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return Float32Array.from(vector, (value) => value / norm);
};

const toBase64 = (vector: Float32Array) =>
  Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64");

const fromBase64 = (text: string) =>
  new Float32Array(Uint8Array.from(Buffer.from(text, "base64")).buffer);

const dot = (left: Float32Array, right: Float32Array) => {
  let total = 0;
  for (let index = 0; index < left.length; index += 1)
    total += (left[index] ?? 0) * (right[index] ?? 0);
  return total;
};

export const withLinks = (
  markdown: string,
  links: readonly Link[],
  hrefOf: (target: Uuid) => string | undefined,
) => {
  const split = markdown.indexOf("\n\n---\n\n");
  const prose = split === -1 ? markdown : markdown.slice(0, split);
  const searchable = headingFree(prose);
  const spans: { start: number; end: number; href: string; target: Uuid }[] = [];
  for (const link of links) {
    const href = hrefOf(link.target);
    if (href === undefined) continue;
    const start = searchable.indexOf(link.phrase);
    if (start === -1) continue;
    const end = start + link.phrase.length;
    if (spans.some((span) => start < span.end && span.start < end)) continue;
    spans.push({ start, end, href, target: link.target });
  }
  let linked = prose;
  for (const span of spans.toSorted((left, right) => right.start - left.start))
    linked = `${linked.slice(0, span.start)}[${linked.slice(span.start, span.end)}](${span.href})${linked.slice(span.end)}`;
  return {
    markdown: split === -1 ? linked : `${linked}${markdown.slice(split)}`,
    placed: [...new Set(spans.map((span) => span.target))],
  };
};

type Mention = {
  readonly source: Uuid;
  readonly phrase: string;
  readonly about: string;
  readonly sentence: string;
};

export const findLinks = (
  dependencies: {
    readonly embeddings: EmbeddingsService["Service"];
    readonly runner: AskRunner;
  },
  catalogue: readonly Pick<ArticleContent, "id" | "title" | "description">[],
  texts: Stream.Stream<ArticleText>,
  settings: LinkSettings,
) =>
  Effect.gen(function* () {
    const { embeddings, runner } = dependencies;
    const articleById = new Map(catalogue.map((article) => [article.id, article]));
    yield* runner.preloadKind("find_mentions");
    yield* runner.preloadKind("pick_link_target");
    yield* runner.preloadKind("check_link");
    yield* runner.preloadKind("embed");
    const failedQuestions = noFailures();
    const asking = yield* Semaphore.make(settings.concurrency);
    const embedding = yield* Semaphore.make(settings.embedConcurrency);
    const counted = <A>(
      effect: Effect.Effect<A, AskFailed | ProviderRateLimited>,
      fallback: A,
      item: string,
    ) => effect.pipe(Semaphore.withPermit(asking), orNoted(failedQuestions, item, fallback));

    let checkedCount = 0;
    let checkTotal = 0;
    const report = Effect.suspend(() =>
      settings.progress("link_articles", checkedCount, checkTotal),
    );
    const checked = Effect.suspend(() => {
      checkedCount += 1;
      return report;
    });
    const expected = (count: number) =>
      Effect.suspend(() => {
        checkTotal += count;
        return report;
      });

    const embedAll = (inputs: readonly string[]) =>
      Effect.gen(function* () {
        const keys = inputs.map((input) => contentHash(settings.embeddingModel, input));
        const out: (Float32Array | undefined)[] = [];
        const missing: number[] = [];
        for (const [index, key] of keys.entries()) {
          const saved = yield* runner.recall("embed", key, Schema.String);
          if (saved === undefined) missing.push(index);
          out[index] = saved === undefined ? undefined : fromBase64(saved);
        }
        for (let offset = 0; offset < missing.length; offset += EMBEDDING_BATCH) {
          const batch = missing.slice(offset, offset + EMBEDDING_BATCH);
          const vectors = yield* embeddings
            .embed(batch.map((index) => inputs[index] ?? ""))
            .pipe(Semaphore.withPermit(embedding));
          for (const [position, index] of batch.entries()) {
            const vector = normalized(vectors[position] ?? []);
            out[index] = vector;
            yield* runner.keep("embed", keys[index] ?? "", Schema.String, toBase64(vector));
          }
        }
        return out;
      });
    const catalogueVectors = yield* embedAll(
      catalogue.map((article) => `${article.title}. ${article.description}`),
    );
    const articleVector = new Map(
      catalogue.map((article, index) => [article.id, catalogueVectors[index]] as const),
    );
    const ids = catalogue.map((article) => article.id);
    const documentTokens = new Map(
      catalogue.map((article) => [article.id, words(`${article.title} ${article.description}`)]),
    );
    const frequency = new Map<string, number>();
    for (const tokens of documentTokens.values())
      for (const token of new Set(tokens)) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    const idf = new Map(
      [...frequency].map(([token, count]) => [token, Math.log(catalogue.length / count)]),
    );
    const articleWeights = new Map(
      [...documentTokens].map(([id, tokens]) => [id, weighted(tokens, idf)]),
    );

    const shortlist = (mention: Mention, query: Float32Array | undefined) => {
      const others = ids.filter((id) => id !== mention.source);
      const byVector = others
        .map((id) => {
          const vector = articleVector.get(id);
          return [
            id,
            query === undefined || vector === undefined ? 0 : dot(query, vector),
          ] as const;
        })
        .toSorted((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1));
      const queryWeights = weighted(words(`${mention.phrase} ${mention.about}`), idf);
      const byWords = others
        .map((id) => {
          const article = articleWeights.get(id);
          let score = 0;
          for (const [token, value] of queryWeights) score += value * (article?.get(token) ?? 0);
          return [id, score] as const;
        })
        .toSorted((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1));
      const fused = new Map<Uuid, number>();
      for (const ranking of [byVector, byWords])
        ranking.forEach(([id], rank) =>
          fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1)),
        );
      return [...fused]
        .toSorted((left, right) => right[1] - left[1] || (left[0] < right[0] ? -1 : 1))
        .slice(0, CANDIDATES)
        .map(([id]) => id);
    };

    const linkMention = (mention: Mention, query: Float32Array | undefined) =>
      Effect.gen(function* () {
        const candidates = shortlist(mention, query);
        const listing = candidates
          .map((id, position) => {
            const article = articleById.get(id);
            return `${position + 1}. ${article?.title ?? ""} — ${article?.description ?? ""}`;
          })
          .join("\n");
        const pick = yield* counted(
          runner.ask({
            kind: "pick_link_target",
            model: settings.pickModel,
            messages: [
              {
                role: "user",
                content: settings.pickPrompt
                  .replace("{sentence}", () => mention.sentence)
                  .replace("{phrase}", () => mention.phrase)
                  .replace("{candidates}", () => listing),
              },
            ],
            temperature: settings.pickTemperature,
            reasoningEffort: settings.pickReasoningEffort,
            responseFormat: linkPickFormat,
            answer: Pick,
          }),
          { choice: 0 },
          `link target for "${mention.phrase}" in "${articleById.get(mention.source)?.title ?? mention.source}"`,
        );
        const target = candidates[pick.choice - 1];
        const article = target === undefined ? undefined : articleById.get(target);
        if (target === undefined || article === undefined) return [];
        const check = yield* counted(
          runner.ask({
            kind: "check_link",
            model: settings.checkModel,
            temperature: settings.checkTemperature,
            reasoningEffort: settings.checkReasoningEffort,
            messages: [
              {
                role: "user",
                content: settings.checkPrompt
                  .replace("{sentence}", () => mention.sentence)
                  .replace("{phrase}", () => mention.phrase)
                  .replace("{title}", () => article.title)
                  .replace("{description}", () => article.description),
              },
            ],
            responseFormat: linkCheckFormat,
            answer: Check,
          }),
          { verdict: "no" as const },
          `link check for "${mention.phrase}" in "${articleById.get(mention.source)?.title ?? mention.source}"`,
        );
        return check.verdict === "yes" ? [{ phrase: mention.phrase, target }] : [];
      }).pipe(Effect.tap(() => checked));

    const linkArticle = (text: ArticleText) =>
      Effect.gen(function* () {
        yield* expected(1);
        const prose = proseOf(text.body.split("\n\n---\n\n")[0] ?? text.body);
        const mentions = yield* counted(
          runner
            .ask({
              kind: "find_mentions",
              model: settings.pickModel,
              messages: [
                { role: "user", content: settings.mentionPrompt.replace("{prose}", () => prose) },
              ],
              temperature: settings.pickTemperature,
              reasoningEffort: settings.pickReasoningEffort,
              responseFormat: articleMentionsFormat,
              answer: MentionList,
            })
            .pipe(
              Effect.map((answer) => {
                const searchable = headingFree(prose);
                const seen = new Set<string>();
                return answer.mentions.flatMap((mention): Mention[] => {
                  const phrase = mention.phrase.trim();
                  const at = phrase === "" ? -1 : searchable.indexOf(phrase);
                  if (at === -1 || seen.has(phrase.toLowerCase())) return [];
                  seen.add(phrase.toLowerCase());
                  return [
                    {
                      source: text.id,
                      phrase,
                      about: mention.about.trim(),
                      sentence: sentenceAround(prose, at, at + phrase.length),
                    },
                  ];
                });
              }),
            ),
          [],
          `mentions in "${text.title}"`,
        );
        yield* checked;
        yield* expected(mentions.length);
        const vectors = yield* embedAll(
          mentions.map((mention) => searchQueryInput(`${mention.phrase}: ${mention.about}`)),
        );
        const links = yield* Effect.forEach(
          mentions,
          (mention, index) => linkMention(mention, vectors[index]),
          { concurrency: "unbounded" },
        );
        return { id: text.id, mentions: mentions.length, links: links.flat() };
      });

    const results = yield* texts.pipe(
      Stream.mapEffect(linkArticle, { concurrency: settings.concurrency, unordered: true }),
      Stream.runCollect,
    );
    const linksOfArticle = new Map(results.map((result) => [result.id, result.links]));
    const linksOf = new Map<Uuid, Link[]>();
    for (const article of catalogue)
      for (const link of linksOfArticle.get(article.id) ?? []) append(linksOf, article.id, link);
    return {
      linksOf,
      mentions: results.reduce((total, result) => total + result.mentions, 0),
      links: results.reduce((total, result) => total + result.links.length, 0),
      failedQuestions: sortedFailures(failedQuestions),
    };
  });
