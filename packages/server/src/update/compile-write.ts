import {
  anchors,
  type VaultDatabase,
  ideas,
  inUuidArray,
  searchIndex,
  sourceDocuments,
} from "@great-minds/database";
import { passageId, type Uuid } from "@great-minds/domain";
import { and, asc, eq } from "drizzle-orm";
import { Array, Effect, Result, Schema } from "effect";

import { append } from "../platform/collections.ts";
import { type AskRunner, failuresOf, type Progress } from "./compile-asks.ts";
import type { ReasoningEffort } from "../platform/config.ts";
import { replyFormat } from "./compile-themes.ts";
import { spelledTags } from "../sources/tag-spelling.ts";

const ArticleBody = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((body) => {
      const trimmed = body.trim();
      return trimmed.length > 0 && !trimmed.startsWith("---") && /^# /m.test(trimmed);
    }),
  ),
);

export const WrittenArticle = Schema.Struct({
  body: ArticleBody,
  tags: Schema.Array(Schema.String),
});

export const articleFormat = replyFormat("article", {
  type: "object",
  properties: { body: { type: "string" }, tags: { type: "array", items: { type: "string" } } },
  required: ["body", "tags"],
  additionalProperties: true,
});

export type ArticleContent = {
  readonly id: Uuid;
  readonly title: string;
  readonly description: string;
  readonly ideaIds: readonly Uuid[];
};

export type WriterSettings = {
  readonly model: string;
  readonly prompt: string;
  readonly temperature: number | undefined;
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly concurrency: number;
  readonly progress: Progress;
};

export type PublishedArticle = {
  readonly id: Uuid;
  readonly markdown: string;
  readonly tags: readonly string[];
};

const withFootnotes = (body: string, footnotes: readonly string[]) => {
  const display = new Map<number, number>();
  const notes: string[] = [];
  const text = body
    .trim()
    .replace(/( ?)\[\^(\d+)\]/g, (_marker, space: string, raw: string) => {
      const number = Number(raw);
      const note = footnotes[number - 1];
      if (note === undefined) return "";
      let shown = display.get(number);
      if (shown === undefined) {
        shown = notes.length + 1;
        display.set(number, shown);
        notes.push(`[^${shown}]: ${note}`);
      }
      return `${space}[^${shown}]`;
    })
    .trimEnd();
  return notes.length === 0 ? `${text}\n` : `${text}\n\n---\n\n${notes.join("\n")}\n`;
};

export const writeArticles = (
  dependencies: { readonly db: VaultDatabase; readonly runner: AskRunner },
  articles: readonly ArticleContent[],
  settings: WriterSettings,
  onWritten: (article: PublishedArticle) => Effect.Effect<void> = () => Effect.void,
) =>
  Effect.gen(function* () {
    const { db, runner } = dependencies;
    const ideaIds = [...new Set(articles.flatMap((article) => article.ideaIds))];
    const ideaRows = yield* db.query((d) =>
      d
        .select({
          ideaId: ideas.ideaId,
          documentId: ideas.documentId,
          kind: ideas.kind,
          label: ideas.label,
          description: ideas.description,
        })
        .from(ideas)
        .where(inUuidArray(ideas.ideaId, ideaIds)),
    );
    const anchorRows = yield* db.query((d) =>
      d
        .select({
          ideaId: anchors.ideaId,
          claim: anchors.claim,
          quote: anchors.quote,
          chunkIndex: anchors.chunkIndex,
          heading: searchIndex.heading,
        })
        .from(anchors)
        .innerJoin(ideas, eq(ideas.ideaId, anchors.ideaId))
        .innerJoin(sourceDocuments, eq(sourceDocuments.id, ideas.documentId))
        .leftJoin(
          searchIndex,
          and(
            eq(searchIndex.path, sourceDocuments.filePath),
            eq(searchIndex.chunkIndex, anchors.chunkIndex),
          ),
        )
        .where(inUuidArray(anchors.ideaId, ideaIds))
        .orderBy(asc(anchors.ideaId), asc(anchors.position)),
    );
    const sourceRows = yield* db.query((d) =>
      d
        .select({
          id: sourceDocuments.id,
          title: sourceDocuments.title,
          author: sourceDocuments.author,
          publishedDate: sourceDocuments.publishedDate,
          precis: sourceDocuments.precis,
          filePath: sourceDocuments.filePath,
        })
        .from(sourceDocuments)
        .where(
          inUuidArray(sourceDocuments.id, [...new Set(ideaRows.map((idea) => idea.documentId))]),
        ),
    );
    const ideaById = new Map(ideaRows.map((idea) => [idea.ideaId, idea]));
    const anchorsOf = new Map<Uuid, (typeof anchorRows)[number][]>();
    for (const anchor of anchorRows) append(anchorsOf, anchor.ideaId, anchor);
    const sourceById = new Map(sourceRows.map((source) => [source.id, source]));

    const prepare = (article: ArticleContent) => {
      const bySource = new Map<Uuid, (typeof ideaRows)[number][]>();
      for (const ideaId of article.ideaIds.toSorted()) {
        const idea = ideaById.get(ideaId);
        if (idea !== undefined) append(bySource, idea.documentId, idea);
      }
      const footnotes: string[] = [];
      const lines: string[] = [];
      for (const [documentId, contributions] of bySource) {
        const source = sourceById.get(documentId);
        if (source === undefined) continue;
        const title = source.title?.trim() || "Untitled";
        const date = source.publishedDate?.trim();
        const label = date ? `${title} (${date})` : title;
        lines.push(`### Source: ${title}`);
        if (source.author?.trim()) lines.push(`Document author: ${source.author.trim()}`);
        if (date) lines.push(`Publication date: ${date}`);
        if (source.precis?.trim()) lines.push(`Document summary: ${source.precis.trim()}`);
        for (const idea of contributions) {
          lines.push(`#### Idea: [${idea.kind}] ${idea.label}`, `Description: ${idea.description}`);
          for (const anchor of anchorsOf.get(idea.ideaId) ?? []) {
            if (anchor.chunkIndex === null) continue;
            const quote = anchor.quote.replace(/\s+/g, " ").trim();
            const link = `${source.filePath}#${passageId(anchor.chunkIndex)}`;
            const number = footnotes.push(`[${label}](${link}) — "${quote}"`);
            lines.push(`[^${number}] claim: ${anchor.claim}`);
            if (anchor.heading && anchor.heading !== title)
              lines.push(`Section: ${anchor.heading}`);
            lines.push(`Excerpt: ${quote}`);
          }
        }
        lines.push("");
      }
      const prompt = settings.prompt
        .replace("{title}", () => article.title)
        .replace("{description}", () => article.description)
        .replace("{idea_block}", () => lines.join("\n"));
      return { footnotes, prompt };
    };

    let writtenCount = 0;
    yield* settings.progress("write_articles", 0, articles.length);
    const written = yield* Effect.forEach(
      articles,
      (article) => {
        const { footnotes, prompt } = prepare(article);
        return runner
          .ask({
            kind: "write_article",
            model: settings.model,
            messages: [{ role: "user", content: prompt }],
            temperature: settings.temperature,
            reasoningEffort: settings.reasoningEffort,
            responseFormat: articleFormat,
            answer: WrittenArticle,
          })
          .pipe(
            Effect.map((answer): PublishedArticle => ({
              id: article.id,
              markdown: withFootnotes(answer.body, footnotes),
              tags: spelledTags(answer.tags),
            })),
            Effect.tap(onWritten),
            Effect.map(Result.succeed),
            Effect.catchTag("AskFailed", (error) =>
              Effect.succeed(Result.fail({ item: article.title, reason: error.reason })),
            ),
            Effect.tap(() =>
              Effect.suspend(() => {
                writtenCount += 1;
                return settings.progress("write_articles", writtenCount, articles.length);
              }),
            ),
          );
      },
      { concurrency: settings.concurrency },
    );
    const [published, failed] = Array.separate(written);
    return { articles: published, failedArticles: failuresOf(failed) };
  });
