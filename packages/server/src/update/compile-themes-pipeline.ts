import {
  AccountDatabase,
  VaultFiles,
  backlinks,
  topicLinks,
  topics,
  wikiArticles,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { inArray } from "drizzle-orm";
import { Cause, Effect, Option, Queue, Stream } from "effect";

import { makeArticlePublisher } from "./article-publisher.ts";
import { buildArticles } from "./compile-articles.ts";
import { makeAskRunner } from "./compile-asks.ts";
import { COMPILE_STEP_LABELS, topicContentHash, type ValidatedTopic } from "./compile-contract.ts";
import { type ArticleText, findLinks, withLinks } from "./compile-links.ts";
import { pickSuccessors } from "./compile-successors.ts";
import {
  groupThemes,
  loadBlocks,
  loadLibrary,
  pairCandidates,
  proposeTopics,
} from "./compile-themes.ts";
import { writeArticles } from "./compile-write.ts";
import { AppConfig } from "../platform/config.ts";
import { EmbeddingsService } from "../platform/embeddings.ts";
import { LanguageModel } from "../platform/llm.ts";
import { StructuredLogger } from "../platform/logging.ts";
import { progressStepper, PipelineRunsService } from "../runs/pipeline-runs.ts";
import { loadPrompt } from "../vaults/prompts.ts";
import { ContentStorage } from "../platform/storage.ts";
import { readVaultConfig } from "../vaults/vault-config.ts";
import { type Failures, SET_ASIDE_MESSAGE } from "./failure-ledger.ts";
import { makeRebuildSearchScope } from "./search-indexing.ts";
import { saveTopics, vacateSlugs } from "./topic-state.ts";

const PIVOTS_IN_FLIGHT = 120;

const slugify = (title: string, seen: Set<string>) => {
  const base =
    title
      .toLowerCase()
      .replaceAll("'", "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "topic";
  let slug = base;
  let suffix = 2;
  while (seen.has(slug)) {
    slug = `${base}-${suffix}`;
    suffix += 1;
  }
  seen.add(slug);
  return slug;
};

const tightFootnotes = (markdown: string) => markdown.replace(/ +(\[\^\d+\])/g, "$1");

export const makeThemesPipeline = Effect.gen(function* () {
  const config = yield* AppConfig;
  const account = yield* AccountDatabase;
  const db = (yield* VaultFiles).vault;
  const embeddings = yield* EmbeddingsService;
  const languageModel = yield* LanguageModel;
  const logger = yield* StructuredLogger;
  const pipeline = yield* PipelineRunsService;
  const storage = yield* ContentStorage;
  const publisher = yield* makeArticlePublisher;
  const rebuildSearchScope = yield* makeRebuildSearchScope;
  const embeddingsFor = (vaultId: Uuid, runId: Uuid, phase: string) => ({
    embed: (texts: readonly string[]) =>
      embeddings.embed(texts, { vaultId, runId, eventType: "compile", phase }),
  });
  const runnerFor = (vaultId: Uuid, runId: Uuid) =>
    makeAskRunner({ account, db: db(vaultId), languageModel, logger }, { vaultId, runId });
  const warn = (vaultId: Uuid, runId: Uuid, phase: string, failures: Failures, message: string) =>
    Effect.gen(function* () {
      if (failures.failed.length > 0)
        yield* pipeline.recordWarning(vaultId, runId, {
          phase,
          message,
          count: failures.failed.length,
          items: failures.failed,
        });
      if (failures.setAside.length > 0)
        yield* pipeline.recordWarning(vaultId, runId, {
          phase,
          message: `${message}: ${SET_ASIDE_MESSAGE}`,
          count: failures.setAside.length,
          items: failures.setAside,
        });
    });
  const promptsFor = (vaultId: Uuid) =>
    Effect.gen(function* () {
      const vaultConfig = yield* readVaultConfig(storage, vaultId);
      const hint = vaultConfig.thematicHint.trim();
      const focus =
        hint === "" ? "" : ` Its editorial focus: ${/[.!?]$/.test(hint) ? hint : `${hint}.`}`;
      return (name: string) =>
        loadPrompt(storage, vaultId, name).pipe(
          Effect.map((text) => text.replaceAll("{vault_focus}", () => focus)),
        );
    });

  const abstract = (vaultId: Uuid, runId: Uuid) =>
    Effect.gen(function* () {
      const runner = yield* runnerFor(vaultId, runId);
      const prompt = yield* promptsFor(vaultId);
      const steps = progressStepper(
        pipeline,
        vaultId,
        runId,
        "abstract",
        COMPILE_STEP_LABELS.abstract,
      );
      const themeSettings = {
        model: config.mapModel,
        temperature: Option.getOrUndefined(config.mapTemperature),
        reasoningEffort: Option.getOrUndefined(config.mapReasoningEffort),
        proposePrompt: yield* prompt("propose_topics"),
        judgePrompt: yield* prompt("judge_same_topic"),
        concurrency: config.compileEnrichConcurrency,
        pivotsInFlight: PIVOTS_IN_FLIGHT,
        progress: steps.progress,
      };
      yield* steps.start("propose_topics");
      const library = yield* loadLibrary(db(vaultId));
      const proposed = yield* proposeTopics(
        { db: db(vaultId), embeddings: embeddingsFor(vaultId, runId, "embed:topics"), runner },
        library,
        themeSettings,
      );
      yield* steps.start("group_topics");
      yield* pairCandidates(db(vaultId));
      const blocks = yield* loadBlocks(db(vaultId), library);
      const grouped = yield* groupThemes({ db: db(vaultId), runner }, blocks, themeSettings);
      yield* steps.start("build_articles");
      const built = yield* buildArticles({ db: db(vaultId), runner }, blocks, grouped.themes, {
        model: config.mapModel,
        temperature: Option.getOrUndefined(config.mapTemperature),
        reasoningEffort: Option.getOrUndefined(config.mapReasoningEffort),
        mergePrompt: yield* prompt("judge_same_entry"),
        placePrompt: yield* prompt("place_in_article"),
        concurrency: config.compileEnrichConcurrency,
        pivotsInFlight: PIVOTS_IN_FLIGHT,
        progress: steps.progress,
      });
      yield* warn(
        vaultId,
        runId,
        "propose_topics",
        proposed.failedDocuments,
        "documents could not be read for topics",
      );
      yield* warn(
        vaultId,
        runId,
        "build_articles",
        {
          failed: [...grouped.failedJudgments.failed, ...built.failedQuestions.failed],
          setAside: [...grouped.failedJudgments.setAside, ...built.failedQuestions.setAside],
        },
        "grouping questions failed",
      );

      const existing = yield* db(vaultId).query((d) =>
        d
          .select({
            topicId: topics.topicId,
            slug: topics.slug,
            status: topics.articleStatus,
            title: topics.title,
            description: topics.description,
          })
          .from(topics),
      );
      const kept = new Set(built.articles.map((article) => article.id));
      const existingById = new Map(existing.map((topic) => [topic.topicId, topic]));
      const seen = new Set(
        existing.filter((topic) => kept.has(topic.topicId)).map((topic) => topic.slug),
      );
      const validated = built.articles.map((article): ValidatedTopic => ({
        topicId: article.id,
        slug: existingById.get(article.id)?.slug ?? slugify(article.title, seen),
        title: article.title,
        description: article.description,
        subsumedIdeaIds: article.ideaIds,
      }));
      const articleOfTheme = new Map(
        built.articles.flatMap((article) =>
          article.themeIds.map((themeId) => [themeId, article.id] as const),
        ),
      );
      const retiring = existing.filter(
        (topic) => !kept.has(topic.topicId) && topic.status !== "archived",
      );
      const successors = yield* pickSuccessors(
        { db: db(vaultId), runner },
        retiring
          .filter((topic) => !articleOfTheme.has(topic.topicId))
          .map((topic) => ({
            id: topic.topicId,
            title: topic.title,
            description: topic.description,
          })),
        built.articles,
        {
          model: config.mapModel,
          prompt: yield* prompt("pick_successor"),
          temperature: Option.getOrUndefined(config.mapTemperature),
          reasoningEffort: Option.getOrUndefined(config.mapReasoningEffort),
          concurrency: config.compileEnrichConcurrency,
        },
      );
      yield* warn(
        vaultId,
        runId,
        "build_articles",
        successors.failedQuestions,
        "successor questions failed",
      );
      yield* publisher.archiveTransitions(
        vaultId,
        runId,
        retiring.map((topic) => ({
          topicId: topic.topicId,
          slug: topic.slug,
          supersededBy:
            articleOfTheme.get(topic.topicId) ?? successors.successorOf.get(topic.topicId) ?? null,
        })),
      );
      const taken = new Set(validated.map((topic) => topic.slug));
      const vacated = existing
        .filter((topic) => !kept.has(topic.topicId) && taken.has(topic.slug))
        .map((topic) => topic.topicId);
      if (vacated.length > 0) yield* db(vaultId).write((d) => vacateSlugs(d, vacated));
      if (validated.length > 0)
        yield* db(vaultId).write((d) =>
          saveTopics(
            d,
            validated.map((topic) => ({
              topicId: topic.topicId,
              slug: topic.slug,
              title: topic.title,
              description: topic.description,
              compiledFromHash: topicContentHash(topic),
            })),
          ),
        );
      yield* steps.finish;
      return validated;
    });

  const render = (vaultId: Uuid, runId: Uuid, validated: readonly ValidatedTopic[]) =>
    Effect.gen(function* () {
      const runner = yield* runnerFor(vaultId, runId);
      const prompt = yield* promptsFor(vaultId);
      const steps = progressStepper(pipeline, vaultId, runId, "render", COMPILE_STEP_LABELS.render);
      yield* steps.start("write_articles");
      const titleOf = new Map(validated.map((topic) => [topic.topicId, topic.title]));
      const fresh = yield* Queue.unbounded<ArticleText, Cause.Done>();
      yield* steps.alongside("link_articles");
      const [written, linked] = yield* Effect.all(
        [
          writeArticles(
            { db: db(vaultId), runner },
            validated.map((topic) => ({
              id: topic.topicId,
              title: topic.title,
              description: topic.description,
              ideaIds: topic.subsumedIdeaIds,
            })),
            {
              model: config.renderModel,
              prompt: yield* prompt("write_article"),
              temperature: Option.getOrUndefined(config.renderTemperature),
              reasoningEffort: Option.getOrUndefined(config.renderReasoningEffort),
              concurrency: config.compileWriteConcurrency,
              progress: steps.progress,
            },
            (article) =>
              Queue.offer(fresh, {
                id: article.id,
                title: titleOf.get(article.id) ?? article.id,
                body: article.markdown,
              }).pipe(Effect.asVoid),
          ).pipe(
            Effect.tap(() => steps.done("write_articles")),
            Effect.ensuring(Queue.end(fresh)),
          ),
          findLinks(
            { embeddings: embeddingsFor(vaultId, runId, "embed:links"), runner },
            validated.map((topic) => ({
              id: topic.topicId,
              title: topic.title,
              description: topic.description,
            })),
            Stream.fromQueue(fresh),
            {
              pickModel: config.mapModel,
              checkModel: config.reduceModel,
              pickTemperature: Option.getOrUndefined(config.mapTemperature),
              checkTemperature: Option.getOrUndefined(config.reduceTemperature),
              pickReasoningEffort: Option.getOrUndefined(config.mapReasoningEffort),
              checkReasoningEffort: Option.getOrUndefined(config.reduceReasoningEffort),
              mentionPrompt: yield* prompt("find_mentions"),
              pickPrompt: yield* prompt("pick_link_target"),
              checkPrompt: yield* prompt("check_link"),
              embeddingModel: config.embeddingModel,
              concurrency: config.compileEnrichConcurrency,
              embedConcurrency: config.compileEmbedConcurrency,
              progress: steps.progress,
            },
          ),
        ],
        { concurrency: "unbounded" },
      );
      yield* steps.start("index_articles");
      const topicById = new Map(validated.map((topic) => [topic.topicId, topic]));
      const live = new Set(written.articles.map((article) => article.id));
      const hrefOf = (target: Uuid) => {
        const topic = topicById.get(target);
        return topic === undefined || !live.has(target) ? undefined : `wiki/${topic.slug}.md`;
      };
      const placed: { sourceTopicId: Uuid; targetTopicId: Uuid }[] = [];
      for (const article of written.articles) {
        const topic = topicById.get(article.id);
        if (topic === undefined) continue;
        const text = withLinks(article.markdown, linked.linksOf.get(article.id) ?? [], hrefOf);
        for (const target of text.placed)
          if (target !== article.id)
            placed.push({ sourceTopicId: article.id, targetTopicId: target });
        yield* publisher.materializeArticle(vaultId, runId, topic, {
          body: tightFootnotes(text.markdown),
          tags: article.tags,
        });
      }
      const ids = validated.map((topic) => topic.topicId);
      if (ids.length > 0)
        yield* db(vaultId).write((d) =>
          d.delete(topicLinks).where(inArray(topicLinks.sourceTopicId, ids)),
        );
      const edges = new Map<string, { sourceTopicId: Uuid; targetTopicId: Uuid }>();
      for (const [source, links] of linked.linksOf)
        for (const link of links)
          if (live.has(source) && live.has(link.target) && source !== link.target)
            edges.set(`${source}>${link.target}`, {
              sourceTopicId: source,
              targetTopicId: link.target,
            });
      if (edges.size > 0)
        yield* db(vaultId).write((d) => d.insert(topicLinks).values([...edges.values()]));
      const pages =
        ids.length === 0
          ? []
          : yield* db(vaultId).query((d) =>
              d
                .select({ id: wikiArticles.id, topicId: wikiArticles.topicId })
                .from(wikiArticles)
                .where(inArray(wikiArticles.topicId, ids)),
            );
      const pageOf = new Map(pages.map((page) => [page.topicId, page.id]));
      const rewritten = pages.filter((page) => live.has(page.topicId)).map((page) => page.id);
      if (rewritten.length > 0)
        yield* db(vaultId).write((d) =>
          d.delete(backlinks).where(inArray(backlinks.sourceArticleId, rewritten)),
        );
      const pageEdges = placed.flatMap((edge) => {
        const sourceArticleId = pageOf.get(edge.sourceTopicId);
        const targetArticleId = pageOf.get(edge.targetTopicId);
        return sourceArticleId === undefined || targetArticleId === undefined
          ? []
          : [{ sourceArticleId, targetArticleId }];
      });
      if (pageEdges.length > 0)
        yield* db(vaultId).write((d) => d.insert(backlinks).values(pageEdges));
      yield* warn(
        vaultId,
        runId,
        "write_articles",
        written.failedArticles,
        `of ${validated.length} articles could not be written`,
      );
      yield* warn(vaultId, runId, "link_articles", linked.failedQuestions, "link questions failed");
      yield* rebuildSearchScope(vaultId, runId, "wiki");
      yield* steps.finish;
    });

  return { abstract, render };
});
