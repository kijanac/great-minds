import { errorDetails, Uuid } from "@great-minds/domain";
import { Record, Schema, Struct } from "effect";

import { contentHash } from "../platform/crypto.ts";
import { SET_ASIDE_MESSAGE } from "./failure-ledger.ts";

export const LEFT_OUT_MESSAGE = "source files could not be registered and were left out";
export const UNSEARCHABLE_MESSAGE = `documents not searchable (embedding timed out): ${SET_ASIDE_MESSAGE}`;

export const COMPILE_STAGES = {
  search: { label: "Search", title: "Making sources searchable" },
  reading: { label: "Reading", title: "Reading your sources" },
  topics: { label: "Finding topics", title: "Finding topics" },
  articles: { label: "Building articles", title: "Building articles" },
  writing: { label: "Writing", title: "Writing articles" },
  linking: { label: "Linking", title: "Linking articles" },
} as const;

type PhaseDefinition = {
  readonly needsTopics: boolean;
  readonly steps: Record<
    string,
    { readonly label: string; readonly stage: keyof typeof COMPILE_STAGES }
  >;
};

export const COMPILE_PHASES = {
  ingest: {
    needsTopics: false,
    steps: { index_sources: { label: "Making sources searchable", stage: "search" } },
  },
  extract: {
    needsTopics: false,
    steps: {
      extract_cards: { label: "Reading sources", stage: "reading" },
      embed_ideas: { label: "Embedding new ideas", stage: "reading" },
    },
  },
  abstract: {
    needsTopics: false,
    steps: {
      propose_topics: { label: "Finding each source's topics", stage: "topics" },
      group_topics: { label: "Grouping topics into themes", stage: "articles" },
      build_articles: { label: "Building articles from themes", stage: "articles" },
    },
  },
  derive: {
    needsTopics: true,
    steps: { find_related: { label: "Relating articles", stage: "articles" } },
  },
  render: {
    needsTopics: true,
    steps: {
      write_articles: { label: "Writing articles", stage: "writing" },
      link_articles: { label: "Linking articles", stage: "linking" },
      index_articles: { label: "Indexing articles for search", stage: "linking" },
    },
  },
  publish: {
    needsTopics: false,
    steps: { finalize_compile: { label: "Finishing", stage: "linking" } },
  },
} as const satisfies Record<string, PhaseDefinition>;

export const COMPILE_PHASE_ORDER = Struct.keys(COMPILE_PHASES);

export const COMPILE_STEP_LABELS = Record.map(COMPILE_PHASES, (phase: PhaseDefinition) =>
  Record.map(phase.steps, (step) => step.label),
);

export const CompilePhase = Schema.Literals(COMPILE_PHASE_ORDER);
export type CompilePhase = typeof CompilePhase.Type;

export class CompilePhaseFailed extends Schema.TaggedError<CompilePhaseFailed>()(
  "CompilePhaseFailed",
  { phase: CompilePhase, errorType: Schema.String, message: Schema.String },
) {}

export const ValidatedTopic = Schema.Struct({
  topicId: Uuid,
  slug: Schema.String,
  title: Schema.String,
  description: Schema.String,
  subsumedIdeaIds: Schema.Array(Uuid),
});
export type ValidatedTopic = typeof ValidatedTopic.Type;

export type ArchiveTransition = {
  readonly topicId: Uuid;
  readonly slug: string;
  readonly supersededBy: Uuid | null;
};

export const topicContentHash = (topic: ValidatedTopic) =>
  contentHash(topic.title, topic.description, ...topic.subsumedIdeaIds.toSorted());

const PHASE_FAILURE_MESSAGE_LIMIT = 500;

export const phaseFailure = (phase: CompilePhase, cause: unknown) => {
  const error = errorDetails(cause);
  return new CompilePhaseFailed({
    phase,
    errorType: error.errorType,
    message:
      error.message.length > PHASE_FAILURE_MESSAGE_LIMIT
        ? `${error.message.slice(0, PHASE_FAILURE_MESSAGE_LIMIT)}…`
        : error.message,
  });
};
