import { sourceDocuments, wikiArticles } from "@great-minds/database";
import { inArray } from "drizzle-orm";
import { Effect } from "effect";

import { type ResearchContext, type ToolEnv, ToolMiss } from "./tool.ts";

type SourceLabelRow = {
  readonly filePath: string;
  readonly title: string | null;
  readonly author: string | null;
  readonly publishedDate: string | null;
  readonly genre: string | null;
  readonly tags: readonly string[];
  readonly derivedExtras: Readonly<Record<string, string | readonly string[] | null>>;
};

const present = (value: string | null): value is string => value !== null && value.length > 0;

const sourceLabel = (row: SourceLabelRow, fields: readonly string[]) => {
  const byline = [row.author, row.publishedDate].filter(present).join(", ");
  const head = [row.title ?? "(untitled)", byline, row.genre ?? ""].filter((part) => part !== "");
  const details = [
    ...(row.tags.length > 0 ? [`tags: ${row.tags.join(", ")}`] : []),
    ...fields.flatMap((name) => {
      const value = row.derivedExtras[name];
      const shown = typeof value === "string" ? value : value?.join(", ");
      return shown ? [`${name}: ${shown}`] : [];
    }),
  ];
  return [head.join(" — "), ...details].join("\n");
};

export type DocumentLabel = {
  // What the tools show the model about the document.
  readonly label: string;
  // The work's name, used as the visible label of a citation link.
  readonly title: string;
};

const fileTitle = (path: string) =>
  (path.split("/").at(-1) ?? path).replace(/\.md$/, "").replaceAll("-", " ");

export const documentLabels = (
  env: ToolEnv,
  context: ResearchContext,
  paths: readonly string[],
): Effect.Effect<ReadonlyMap<string, DocumentLabel>, ToolMiss> =>
  Effect.gen(function* () {
    const wanted = [...new Set(paths)];
    const raw = wanted.filter((path) => !path.startsWith("wiki/"));
    const wiki = wanted.filter((path) => path.startsWith("wiki/"));
    const db = env.vaultFiles.vault(context.vaultId);
    const config = yield* env
      .vaultConfig(context.vaultId)
      .pipe(Effect.mapError((error) => new ToolMiss({ message: error.message })));
    const fields = config.enrichedFields.map((field) => field.name);
    const [sources, articles] = yield* Effect.all(
      [
        raw.length === 0
          ? Effect.succeed([])
          : db.query((d) =>
              d
                .select({
                  filePath: sourceDocuments.filePath,
                  title: sourceDocuments.title,
                  author: sourceDocuments.author,
                  publishedDate: sourceDocuments.publishedDate,
                  genre: sourceDocuments.genre,
                  tags: sourceDocuments.tags,
                  derivedExtras: sourceDocuments.derivedExtras,
                })
                .from(sourceDocuments)
                .where(inArray(sourceDocuments.filePath, raw)),
            ),
        wiki.length === 0
          ? Effect.succeed([])
          : db.query((d) =>
              d
                .select({ filePath: wikiArticles.filePath, title: wikiArticles.title })
                .from(wikiArticles)
                .where(inArray(wikiArticles.filePath, wiki)),
            ),
      ],
      { concurrency: "unbounded" },
    );
    return new Map<string, DocumentLabel>([
      ...sources.map(
        (row) =>
          [
            row.filePath,
            {
              label: sourceLabel(row, fields),
              title: present(row.title) ? row.title : fileTitle(row.filePath),
            },
          ] as const,
      ),
      ...articles.map(
        (row) =>
          [
            row.filePath,
            { label: `${row.title} — article`, title: row.title || fileTitle(row.filePath) },
          ] as const,
      ),
    ]);
  });

export const labelled = (labels: ReadonlyMap<string, DocumentLabel>, path: string) => {
  const label = labels.get(path);
  return label === undefined ? "" : `${label.label}\n`;
};

export const titleOf = (labels: ReadonlyMap<string, DocumentLabel>, path: string) =>
  labels.get(path)?.title ?? fileTitle(path);
