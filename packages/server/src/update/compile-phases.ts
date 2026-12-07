import {
  VaultFiles,
  ideas,
  inUuidArray,
  sourceDocuments,
  topicMembership,
  topicRelated,
  uuidPairs,
} from "@great-minds/database";
import type { Uuid } from "@great-minds/domain";
import { and, asc, inArray } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { COMPILE_STEP_LABELS, LEFT_OUT_MESSAGE, type ValidatedTopic } from "./compile-contract.ts";
import { makeCompileExtract } from "./compile-extract.ts";
import { makeThemesPipeline } from "./compile-themes-pipeline.ts";
import type { VaultConfigMalformed } from "../vaults/vault-config.ts";
import { AppConfig } from "../platform/config.ts";
import type { EmbeddingBatchFailed } from "../platform/embeddings.ts";
import { PipelineRunsService, progressSteps } from "../runs/pipeline-runs.ts";
import type { StorageFileMissing } from "../platform/storage.ts";
import { append } from "../platform/collections.ts";
import { SourceDocumentsService } from "../sources/source-documents.ts";
import { makeRebuildSearchScope, SEARCH_WRITE_BATCH } from "./search-indexing.ts";

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

type PhaseError = EmbeddingBatchFailed | StorageFileMissing | VaultConfigMalformed;

type CompilePhasesShape = {
  readonly ingest: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void, PhaseError>;
  readonly index: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void, PhaseError>;
  readonly extract: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void, PhaseError>;
  readonly abstract: (
    vaultId: Uuid,
    runId: Uuid,
  ) => Effect.Effect<readonly ValidatedTopic[], PhaseError>;
  readonly derive: (
    vaultId: Uuid,
    runId: Uuid,
    validated: readonly ValidatedTopic[],
  ) => Effect.Effect<void, PhaseError>;
  readonly render: (
    vaultId: Uuid,
    runId: Uuid,
    validated: readonly ValidatedTopic[],
  ) => Effect.Effect<void, PhaseError>;
  readonly publish: (vaultId: Uuid, runId: Uuid) => Effect.Effect<void, PhaseError>;
};

export class CompilePhases extends Context.Service<CompilePhases, CompilePhasesShape>()(
  "@great-minds/server/CompilePhases",
) {}

const makeCompilePhases = Effect.gen(function* () {
  const config = yield* AppConfig;
  const vaultFiles = yield* VaultFiles;
  const pipeline = yield* PipelineRunsService;
  const sourceRegistry = yield* SourceDocumentsService;
  const rebuildSearchScope = yield* makeRebuildSearchScope;
  const extract = yield* makeCompileExtract;
  const themesPipeline = yield* makeThemesPipeline;

  return {
    ingest: (vaultId, runId) =>
      Effect.gen(function* () {
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "ingest",
          progressSteps(COMPILE_STEP_LABELS.ingest, "register_sources"),
        );
        const found = yield* sourceRegistry.discover(vaultId);
        if (found.setAside.length > 0)
          yield* pipeline.recordWarning(vaultId, runId, {
            phase: "ingest",
            message: LEFT_OUT_MESSAGE,
            count: found.setAside.length,
            items: found.setAside,
          });
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "ingest",
          progressSteps(COMPILE_STEP_LABELS.ingest, "register_sources", {
            completed: new Set(Object.keys(COMPILE_STEP_LABELS.ingest)),
          }),
        );
      }),
    index: (vaultId, runId) =>
      Effect.gen(function* () {
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "index",
          progressSteps(COMPILE_STEP_LABELS.index, "index_sources"),
        );
        yield* rebuildSearchScope(vaultId, runId, "raw");
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "index",
          progressSteps(COMPILE_STEP_LABELS.index, "index_sources", {
            completed: new Set(Object.keys(COMPILE_STEP_LABELS.index)),
          }),
        );
      }),
    extract,
    abstract: themesPipeline.abstract,
    derive: (vaultId, runId, validated) =>
      Effect.gen(function* () {
        if (validated.length === 0) {
          yield* pipeline.updateProgress(
            vaultId,
            runId,
            "derive",
            progressSteps(COMPILE_STEP_LABELS.derive, "find_related", {
              completed: new Set(Object.keys(COMPILE_STEP_LABELS.derive)),
            }),
          );
          return;
        }
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "derive",
          progressSteps(COMPILE_STEP_LABELS.derive, "find_related", {
            counts: { find_related: [0, validated.length] },
          }),
        );
        const documentOfIdea = yield* vaultFiles.vault(vaultId).transaction((tx) =>
          Effect.gen(function* () {
            const requested = [...new Set(validated.flatMap((topic) => topic.subsumedIdeaIds))];
            const sources =
              requested.length === 0
                ? []
                : yield* tx
                    .select({ id: sourceDocuments.id })
                    .from(sourceDocuments)
                    .where(
                      inArray(
                        sourceDocuments.id,
                        tx
                          .select({ id: ideas.documentId })
                          .from(ideas)
                          .where(inUuidArray(ideas.ideaId, requested)),
                      ),
                    )
                    .orderBy(asc(sourceDocuments.id));
            const live =
              sources.length === 0
                ? []
                : yield* tx
                    .select({ id: ideas.ideaId, documentId: ideas.documentId })
                    .from(ideas)
                    .where(
                      and(
                        inUuidArray(ideas.ideaId, requested),
                        inUuidArray(
                          ideas.documentId,
                          sources.map((source) => source.id),
                        ),
                      ),
                    );
            const liveIds = new Set(live.map((idea) => idea.id));
            yield* tx.delete(topicMembership).where(
              inArray(
                topicMembership.topicId,
                validated.map((topic) => topic.topicId),
              ),
            );
            const memberships = validated.flatMap((topic) =>
              topic.subsumedIdeaIds
                .filter((ideaId) => liveIds.has(ideaId))
                .map((ideaId) => ({ topicId: topic.topicId, ideaId })),
            );
            if (memberships.length > 0) {
              yield* tx.insert(topicMembership).select(() =>
                uuidPairs(
                  memberships.map((membership) => membership.topicId),
                  memberships.map((membership) => membership.ideaId),
                ),
              );
            }
            return new Map(live.map((idea) => [idea.id, idea.documentId]));
          }),
        );
        const documentSets = validated.map(
          (topic) =>
            new Set(topic.subsumedIdeaIds.flatMap((ideaId) => documentOfIdea.get(ideaId) ?? [])),
        );
        const topicsOfDocument = new Map<string, number[]>();
        documentSets.forEach((set, index) => {
          for (const documentId of set) append(topicsOfDocument, documentId, index);
        });
        const relatedRows = validated.flatMap((topic, index) => {
          const shared = new Map<number, number>();
          for (const documentId of documentSets[index] ?? [])
            for (const other of topicsOfDocument.get(documentId) ?? [])
              if (other !== index) shared.set(other, (shared.get(other) ?? 0) + 1);
          const size = documentSets[index]?.size ?? 0;
          return [...shared]
            .map(([other, count]) => ({
              topicId: topic.topicId,
              relatedTopicId: validated[other]?.topicId ?? topic.topicId,
              sharedDocuments: count,
              jaccard: count / (size + (documentSets[other]?.size ?? 0) - count),
            }))
            .toSorted(
              (left, right) =>
                right.jaccard - left.jaccard ||
                compareText(left.relatedTopicId, right.relatedTopicId),
            )
            .slice(0, config.compileDeriveRelatedLimit);
        });
        yield* vaultFiles.vault(vaultId).write((d) =>
          d.delete(topicRelated).where(
            inUuidArray(
              topicRelated.topicId,
              validated.map((topic) => topic.topicId),
            ),
          ),
        );
        for (let offset = 0; offset < relatedRows.length; offset += SEARCH_WRITE_BATCH)
          yield* vaultFiles
            .vault(vaultId)
            .write((d) =>
              d.insert(topicRelated).values(relatedRows.slice(offset, offset + SEARCH_WRITE_BATCH)),
            );
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "derive",
          progressSteps(COMPILE_STEP_LABELS.derive, "find_related", {
            completed: new Set(Object.keys(COMPILE_STEP_LABELS.derive)),
            counts: { find_related: [validated.length, validated.length] },
          }),
        );
      }),
    render: themesPipeline.render,
    publish: (vaultId, runId) =>
      Effect.gen(function* () {
        yield* pipeline.updateProgress(
          vaultId,
          runId,
          "publish",
          progressSteps(COMPILE_STEP_LABELS.publish, "finalize_compile"),
        );
        yield* pipeline.recordOutcome(vaultId, runId);
        yield* pipeline.complete(vaultId, runId, {
          phase: "publish",
          steps: progressSteps(COMPILE_STEP_LABELS.publish, "finalize_compile", {
            completed: new Set(Object.keys(COMPILE_STEP_LABELS.publish)),
          }),
        });
      }),
  } satisfies CompilePhasesShape;
});

export const CompilePhasesLive = Layer.effect(CompilePhases, makeCompilePhases);
