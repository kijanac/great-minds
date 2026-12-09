import { citedSectionsOf, type SharedResearchTrace } from "@great-minds/domain";
import { Array as Arr, Struct } from "effect";

import type { PublishedExchange } from "../history/presentation.ts";

export type PublicationResearch = Omit<SharedResearchTrace, "heading_index">;

export const publishResearch = ({
  sources,
  answer,
  status,
}: PublishedExchange): PublicationResearch | undefined => {
  if (!Arr.isReadonlyArrayNonEmpty(sources)) return undefined;
  const keys = new Map<string, string>();
  const documentKey = (path: string) => {
    const existing = keys.get(path);
    if (existing !== undefined) return existing;
    const key = `document-${keys.size + 1}`;
    keys.set(path, key);
    return key;
  };
  const projected = Arr.map(sources, (source): SharedResearchTrace["sources"][number] => {
    const labelIsPath =
      source.type === "article" || source.type === "raw" || source.type === "links";
    return {
      ...Struct.pick(source, ["round", "results", "ranges", "full", "outline", "chunks"]),
      type: source.type,
      label: labelIsPath ? documentKey(source.label) : source.label,
      document_id: null,
      title: source.title || (labelIsPath || source.path !== null ? "Untitled document" : null),
      scope: source.scope,
      path: source.path === null ? null : documentKey(source.path),
      thinking: source.thinking,
      ...(source.hits === undefined
        ? {}
        : {
            hits: source.hits.map((hit) => ({
              path: documentKey(hit.path),
              title: hit.title || "Untitled document",
              chunks: hit.chunks,
            })),
          }),
    };
  });
  const citedSections = new Map<string, ReadonlySet<number>>();
  for (const [path, sections] of citedSectionsOf(answer)) {
    const key = keys.get(path);
    if (key !== undefined) citedSections.set(key, sections);
  }
  return {
    ...(status === "stopped" && answer === "" ? { stopped_before_answer: true } : {}),
    sources: projected,
    cited_sections: citedSections,
  };
};
