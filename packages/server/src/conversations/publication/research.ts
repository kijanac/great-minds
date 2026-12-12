import { citedSectionsOf, type SharedTurn } from "@great-minds/domain";
import { Struct } from "effect";

import type { PublishedExchange } from "../history/presentation.ts";

export const publishResearch = ({ sources, answer }: PublishedExchange): SharedTurn["sources"] => {
  const cited = citedSectionsOf(answer);
  const keys = new Map<string, string>();
  const documentKey = (path: string) => {
    const existing = keys.get(path);
    if (existing !== undefined) return existing;
    const key = `document-${keys.size + 1}`;
    keys.set(path, key);
    return key;
  };
  return sources.map((source) => {
    const read = source.type === "article" || source.type === "raw";
    const labelIsPath = read || source.type === "links";
    const passages = read ? cited.get(source.label) : undefined;
    return {
      ...Struct.pick(source, ["round", "results", "ranges", "full", "outline", "chunks"]),
      type: source.type,
      label: labelIsPath ? documentKey(source.label) : source.label,
      document_id: null,
      title: source.title || (labelIsPath || source.path !== null ? "Untitled document" : null),
      scope: source.scope,
      path: source.path === null ? null : documentKey(source.path),
      thinking: source.thinking,
      ...(passages === undefined ? {} : { cited: [...passages] }),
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
};
