import { Schema } from "effect";

import { citedPassage } from "./passages.ts";

export const Citation = Schema.Struct({
  n: Schema.Int,
  label: Schema.String,
  href: Schema.String,
  path: Schema.String,
  kind: Schema.Literals(["article", "source"]),
});
export type Citation = typeof Citation.Type;

const LINK =
  /(`+|~{3,})[\s\S]*?\1|\[((?:\\.|[^\\[\]]|\[[^\]\n]*\])+)\]\(((?:raw|wiki)\/[^)\s]+)(?: "citation")?\)/g;

export const citationPath = (href: string) => {
  const hash = href.indexOf("#");
  const path = hash === -1 ? href : href.slice(0, hash);
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
};

export const citationsOf = (markdown: string): Citation[] => {
  const seen = new Map<string, Citation>();
  for (const [, , label, href] of markdown.matchAll(LINK)) {
    if (!href) continue;
    const path = citationPath(href);
    if (seen.has(path)) continue;
    seen.set(path, {
      n: seen.size + 1,
      label: (label ?? "").replace(/\\([[\]\\])/g, "$1").trim(),
      href,
      path,
      kind: path.startsWith("wiki/") ? "article" : "source",
    });
  }
  return [...seen.values()];
};

export const citedSectionsOf = (answer: string): ReadonlyMap<string, ReadonlySet<number>> => {
  const cited = new Map<string, Set<number>>();
  for (const [, , , href] of answer.matchAll(LINK)) {
    if (!href) continue;
    const chunk = citedPassage(href);
    if (chunk === null) continue;
    const path = citationPath(href);
    const chunks = cited.get(path) ?? new Set<number>();
    chunks.add(chunk);
    cited.set(path, chunks);
  }
  return cited;
};
