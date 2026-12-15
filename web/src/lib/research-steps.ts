import { citedSectionsOf, type ChunkRange } from "@great-minds/domain";

import type { Exchange, SourceRef } from "#lib/types.ts";
import { sectionLabel } from "#lib/utils.ts";

export interface ReadStep {
  readonly kind: "read";
  readonly source: SourceRef;
  readonly pending: boolean;
  readonly read: ReadonlySet<number>;
  readonly fetching: ReadonlySet<number>;
  readonly cited: ReadonlySet<number>;
}

export interface LookupStep {
  readonly kind: "search" | "query" | "links";
  readonly source: SourceRef;
  readonly pending: boolean;
}

export type ResearchStep = ReadStep | LookupStep;

export interface ReadingTrail {
  readonly step: ReadStep;
  readonly found: SourceRef | null;
  readonly within: readonly SourceRef[];
  readonly cited: ReadonlyMap<number, number>;
  readonly focus: number | null;
}

export interface ResearchRound {
  readonly key: string;
  readonly steps: readonly ResearchStep[];
}

const sections = (ranges: readonly ChunkRange[] | undefined) =>
  (ranges ?? []).flatMap((range) =>
    Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index),
  );

const isRead = (source: SourceRef) => source.type === "article" || source.type === "raw";

export const researchRounds = (sources: readonly SourceRef[], answer = ""): ResearchRound[] => {
  const cited = citedSectionsOf(answer);
  const resolved = new Map(
    sources.filter((source) => isRead(source) && !source.pending).map((s) => [s.label, s]),
  );
  const reads = new Map<string, ReadStep & { fetching: Set<number> }>();
  const steps: ResearchStep[] = [];
  for (const source of sources) {
    if (source.type !== "article" && source.type !== "raw") {
      steps.push({ kind: source.type, source, pending: source.pending === true });
      continue;
    }
    const existing = reads.get(source.label);
    if (existing !== undefined) {
      if (source.pending) for (const chunk of sections(source.ranges)) existing.fetching.add(chunk);
      continue;
    }
    const doc = resolved.get(source.label) ?? source;
    const step = {
      kind: "read" as const,
      source: doc,
      pending: doc.pending === true,
      read: new Set(
        doc.pending
          ? []
          : doc.full && doc.chunks !== undefined
            ? Array.from({ length: doc.chunks }, (_, index) => index)
            : sections(doc.ranges),
      ),
      fetching: new Set(source.pending && source !== doc ? sections(source.ranges) : []),
      cited: doc.cited ? new Set(doc.cited) : (cited.get(source.label) ?? new Set<number>()),
    };
    reads.set(source.label, step);
    steps.push(step);
  }

  const rounds: { key: string; steps: ResearchStep[] }[] = [];
  steps.forEach((step, index) => {
    const round = step.source.round;
    const last = rounds.at(-1);
    if (round !== undefined && last?.key === `round:${round}`) last.steps.push(step);
    else
      rounds.push({ key: round === undefined ? `step:${index}` : `round:${round}`, steps: [step] });
  });
  return rounds;
};

const spans = (sections: ReadonlySet<number>) => {
  const runs: [number, number][] = [];
  for (const section of [...sections].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last !== undefined && section === last[1] + 1) last[1] = section;
    else runs.push([section, section]);
  }
  return runs.map(([from, to]) => sectionLabel(from, to));
};

export const readLabel = (step: ReadStep) => {
  if (step.pending) return "";
  if (step.fetching.size > 0) return `fetching ${spans(step.fetching).join(", ")}…`;
  const chunks = step.source.chunks;
  if (step.source.full === true) return "read in full";
  const read = spans(step.read).join(", ");
  if (step.source.outline === true)
    return read === ""
      ? `outline${chunks === undefined ? "" : ` · ${chunks} sections`}`
      : `${read}${chunks === undefined ? "" : ` of ${chunks}`}`;
  return read === "" ? "" : `${read}${chunks === undefined ? "" : ` of ${chunks}`}`;
};

export function researchTitles(sources: readonly SourceRef[]) {
  const titles = new Map<string, string>();
  for (const source of sources) {
    for (const hit of source.hits ?? []) {
      if (hit.title?.trim()) titles.set(hit.path, hit.title);
    }
  }
  for (const source of sources) {
    if (!source.title?.trim()) continue;
    const path = source.type === "search" ? source.path : source.label;
    if (path) titles.set(path, source.title);
  }
  return titles;
}

export const readingTrail = (
  exchange: Exchange,
  label: string,
  focus: number | null = null,
): ReadingTrail | null => {
  const step = researchRounds(exchange.sources, exchange.answer)
    .flatMap((round) => round.steps)
    .find((item): item is ReadStep => item.kind === "read" && item.source.label === label);
  if (step === undefined) return null;
  return {
    step,
    found:
      exchange.sources.find(
        (source) =>
          source.type === "search" &&
          source.path === null &&
          source.hits?.some((hit) => hit.path === label),
      ) ?? null,
    within: exchange.sources.filter((source) => source.type === "search" && source.path === label),
    cited: new Map(
      [...step.cited].map((chunk) => [
        chunk,
        exchange.citations.find((citation) => citation.path === label)?.n ?? 0,
      ]),
    ),
    focus,
  };
};
