import {
  VaultFiles,
  sourceIncarnations,
  sourceProposals,
  type TransactionClient,
} from "@great-minds/database";
import {
  BadRequest,
  causeFields,
  Conflict,
  Forbidden,
  newUuid,
  NotFound,
  type PageParams,
  type Proposal,
  type ProposalApplication,
  type ProposalCreate,
  type ProposalOverview,
  type ProposalPage,
  type ProposalStatus,
  type ProposalUpdate,
  unlessInterrupted,
  Uuid,
} from "@great-minds/domain";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Context, Effect, Layer, Result } from "effect";
import { stringify as stringifyYaml } from "yaml";

import { backgroundLoop } from "../platform/background-loop.ts";
import { queueCompile } from "../runs/compile-intent-state.ts";
import { StructuredLogger } from "../platform/logging.ts";
import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import { identifySourceMarkdown } from "./source-identity.ts";
import { ProposalStorage } from "../platform/storage.ts";
import {
  admitSource,
  retainSource,
  retireSource,
  type SourceAdmission,
  SourceDocumentsService,
} from "./source-documents.ts";
import { VaultAccessService } from "../vaults/vault-access.ts";

const SOURCE_DELETION_CONTENT_TYPE = "source_deletion";

type DbProposal = typeof sourceProposals.$inferSelect;
type DbDecision = Exclude<DbProposal["status"], "PENDING">;
type DbOutcome = NonNullable<DbProposal["outcome"]>;

type ProposalRecord = {
  readonly proposal: DbProposal;
  readonly sourceDeletedAt: Date | null;
};

type SourceForDeletion = SourceAdmission & { readonly title: string | null };
type ProposalContent = {
  readonly contentType: string;
  readonly title: string | null;
  readonly author: string | null;
  readonly rendered: string;
};

export const discardProposalsBy = (tx: TransactionClient, userId: Uuid) =>
  tx.delete(sourceProposals).where(eq(sourceProposals.userId, userId));

type ProposalsServiceShape = {
  readonly createRendered: (
    vaultId: Uuid,
    source: SourceAdmission,
    userId: Uuid,
    data: ProposalContent,
  ) => Effect.Effect<Proposal, Conflict>;
  readonly create: (
    userId: Uuid,
    vaultId: Uuid,
    input: ProposalCreate,
  ) => Effect.Effect<Proposal, BadRequest | Forbidden>;
  readonly findPendingForDest: (
    vaultId: Uuid,
    destPath: string,
  ) => Effect.Effect<Proposal | undefined>;
  readonly createSourceDeletionRequest: (
    vaultId: Uuid,
    userId: Uuid,
    source: SourceForDeletion,
  ) => Effect.Effect<Proposal, Conflict>;
  readonly list: (
    userId: Uuid,
    vaultId: Uuid,
    query: PageParams & { readonly status?: ProposalStatus },
  ) => Effect.Effect<ProposalPage, Forbidden>;
  readonly get: (
    userId: Uuid,
    vaultId: Uuid,
    proposalId: Uuid,
  ) => Effect.Effect<Proposal, Forbidden | NotFound>;
  readonly review: (
    userId: Uuid,
    vaultId: Uuid,
    proposalId: Uuid,
    input: ProposalUpdate,
  ) => Effect.Effect<Proposal, Conflict | Forbidden | NotFound>;
  readonly reconcileReviewsOnce: () => Effect.Effect<number>;
};

export class ProposalsService extends Context.Service<ProposalsService, ProposalsServiceShape>()(
  "@great-minds/server/ProposalsService",
) {}

const statusFromDb = (status: DbProposal["status"]): ProposalStatus => {
  switch (status) {
    case "PENDING":
      return "pending";
    case "APPROVED":
      return "approved";
    case "REJECTED":
      return "rejected";
  }
};

const statusToDb = (status: ProposalStatus): DbProposal["status"] => {
  switch (status) {
    case "pending":
      return "PENDING";
    case "approved":
      return "APPROVED";
    case "rejected":
      return "REJECTED";
  }
};

const application = (row: DbProposal): ProposalApplication | null => {
  if (row.status !== "APPROVED" || row.reviewedAt === null) return null;
  if (row.completedAt === null) return "applying";
  return row.outcome === "SOURCE_ENDED" ? "not_applied" : "applied";
};

const proposalOverview = (
  vaultId: Uuid,
  { proposal, sourceDeletedAt }: ProposalRecord,
): ProposalOverview => ({
  id: proposal.id,
  vault_id: vaultId,
  status: statusFromDb(proposal.status),
  application: application(proposal),
  source_deleted: sourceDeletedAt !== null,
  title: proposal.title,
  content_type: proposal.contentType,
  created_at: proposal.createdAt,
});

const proposalResponse = (vaultId: Uuid, record: ProposalRecord): Proposal => ({
  ...proposalOverview(vaultId, record),
  user_id: record.proposal.userId,
  author: record.proposal.author,
  dest_path: record.proposal.destPath,
  source_id: record.proposal.sourceId,
});

const liveProposal = (proposal: DbProposal): ProposalRecord => ({
  proposal,
  sourceDeletedAt: null,
});

const proposalStagingPath = (proposalId: Uuid) => `${proposalId}.md`;

const safeSegment = (value: string) => {
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized.length > 0 ? normalized : "user";
};

const buildDocument = (content: string, sourceType: string) =>
  `---\n${stringifyYaml({ source_type: sourceType })}---\n${content}\n`;

const sourceDeletionDocument = (source: SourceForDeletion) =>
  "---\n" +
  stringifyYaml({
    source_type: SOURCE_DELETION_CONTENT_TYPE,
    source_id: source.id,
    source_doc_path: source.filePath,
  }) +
  "---\n" +
  `Request deletion of \`${source.filePath}\`.\n`;

export const ProposalsServiceLive = Layer.effect(
  ProposalsService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const access = yield* VaultAccessService;
    const proposalStorage = yield* ProposalStorage;
    const sourceDocuments = yield* SourceDocumentsService;
    const logger = yield* StructuredLogger;

    const insertProposal = (
      tx: TransactionClient,
      source: SourceAdmission,
      userId: Uuid,
      data: ProposalContent,
    ) =>
      Effect.gen(function* () {
        const rows = yield* tx
          .insert(sourceProposals)
          .values({
            id: newUuid(),
            userId,
            status: "PENDING",
            contentType: data.contentType,
            title: data.title,
            author: data.author,
            destPath: source.filePath,
            sourceId: source.id,
            sourceIncarnationId: source.incarnationId,
          })
          .returning();
        const proposal = rows[0];
        if (proposal === undefined)
          return yield* Effect.die(new Error("proposal insert returned no row"));
        return proposal;
      });

    const stageProposal = (vaultId: Uuid, proposal: DbProposal, rendered: string) =>
      Effect.gen(function* () {
        yield* proposalStorage.writeText(proposalStagingPath(proposal.id), rendered);
        return proposalResponse(vaultId, liveProposal(proposal));
      });

    const createRendered = (
      vaultId: Uuid,
      source: SourceAdmission,
      userId: Uuid,
      data: ProposalContent,
    ) =>
      Effect.gen(function* () {
        const proposal = yield* vaultFiles.vault(vaultId).transaction((tx) =>
          Effect.gen(function* () {
            const current = yield* retainSource(tx, source.incarnationId);
            return yield* insertProposal(tx, current, userId, data);
          }),
        );
        return yield* stageProposal(vaultId, proposal, data.rendered);
      });

    const getForVault = (vaultId: Uuid, proposalId: Uuid) =>
      Effect.gen(function* () {
        const rows = yield* vaultFiles
          .vault(vaultId)
          .query((d) =>
            d
              .select({ proposal: sourceProposals, sourceDeletedAt: sourceIncarnations.deletedAt })
              .from(sourceProposals)
              .leftJoin(
                sourceIncarnations,
                eq(sourceIncarnations.id, sourceProposals.sourceIncarnationId),
              )
              .where(eq(sourceProposals.id, proposalId))
              .limit(1),
          );
        return rows[0];
      });

    const ensureCompileIntent = (vaultId: Uuid) =>
      vaultFiles.vault(vaultId).transaction((tx) => queueCompile(tx));

    const claimDecision = (tx: TransactionClient, proposalId: Uuid, status: DbDecision) =>
      Effect.gen(function* () {
        const rows = yield* tx
          .update(sourceProposals)
          .set({ status, reviewedAt: sql`now()` })
          .where(and(eq(sourceProposals.id, proposalId), eq(sourceProposals.status, "PENDING")))
          .returning();
        const accepted = rows[0];
        if (accepted === undefined) {
          return yield* new Conflict({ detail: "Proposal already reviewed" });
        }
        return accepted;
      });

    const acceptApproval = (vaultId: Uuid, proposal: DbProposal, incarnationId: Uuid) =>
      vaultFiles.vault(vaultId).transaction((tx) =>
        Effect.gen(function* () {
          const accepted = yield* claimDecision(tx, proposal.id, "APPROVED");
          const source = yield* retainSource(tx, incarnationId);
          if (proposal.contentType !== SOURCE_DELETION_CONTENT_TYPE) {
            return { accepted, retired: null };
          }
          const retired = yield* retireSource(tx, source.id, source.incarnationId);
          if (retired === null) {
            return yield* new Conflict({
              detail: "The source changed before this deletion was approved",
            });
          }
          return { accepted, retired };
        }),
      );

    const acceptRejection = (vaultId: Uuid, proposal: DbProposal) =>
      vaultFiles.vault(vaultId).transaction((tx) => claimDecision(tx, proposal.id, "REJECTED"));

    const publishApproved = (vaultId: Uuid, proposal: DbProposal) =>
      Effect.gen(function* () {
        if (proposal.sourceIncarnationId === null)
          return yield* Effect.die(
            new Error(`approved proposal ${proposal.id} has no saved source admission`),
          );
        const source = yield* sourceDocuments
          .admission(vaultId, proposal.sourceIncarnationId)
          .pipe(Effect.catchTag("Conflict", () => Effect.succeed(undefined)));
        if (source === undefined) return "SOURCE_ENDED" satisfies DbOutcome;
        const rendered = yield* proposalStorage
          .readText(proposalStagingPath(proposal.id))
          .pipe(Effect.orDie);
        yield* sourceDocuments.write(vaultId, source, rendered, null);
        yield* ensureCompileIntent(vaultId);
        return "APPLIED" satisfies DbOutcome;
      });

    const markCompleted = (vaultId: Uuid, proposalId: Uuid, outcome: DbOutcome | null) =>
      vaultFiles.vault(vaultId).write((d) =>
        d
          .update(sourceProposals)
          .set({ completedAt: sql`now()`, outcome })
          .where(and(eq(sourceProposals.id, proposalId), isNull(sourceProposals.completedAt))),
      );

    const finishReview = (vaultId: Uuid, proposal: DbProposal) =>
      Effect.gen(function* () {
        if (proposal.status === "PENDING")
          return yield* Effect.die(
            new Error(`proposal ${proposal.id} has no accepted decision to finish`),
          );
        if (
          proposal.status === "APPROVED" &&
          proposal.contentType !== SOURCE_DELETION_CONTENT_TYPE
        ) {
          const outcome = yield* publishApproved(vaultId, proposal);
          yield* markCompleted(vaultId, proposal.id, outcome);
          return;
        }
        yield* proposalStorage.deletePath(proposalStagingPath(proposal.id));
        yield* markCompleted(
          vaultId,
          proposal.id,
          proposal.status === "APPROVED" ? "APPLIED" : null,
        );
      });

    const settleReview = (vaultId: Uuid, proposal: DbProposal) =>
      finishReview(vaultId, proposal).pipe(
        Effect.asVoid,
        Effect.catchCause(
          unlessInterrupted((cause) =>
            logger.warn("proposal_review.completion_deferred", {
              proposal_id: proposal.id,
              vault_id: vaultId,
              ...causeFields(cause),
            }),
          ),
        ),
      );

    const reviewResponse = (vaultId: Uuid, proposalId: Uuid) =>
      Effect.gen(function* () {
        const record = yield* getForVault(vaultId, proposalId);
        if (record === undefined)
          return yield* Effect.die(new Error(`reviewed proposal ${proposalId} not found`));
        return proposalResponse(vaultId, record);
      });

    const repeatedDecision = (vaultId: Uuid, record: ProposalRecord, decision: DbDecision) =>
      Effect.gen(function* () {
        const proposal = record.proposal;
        if (proposal.status !== decision) {
          return yield* new Conflict({
            detail: `Proposal already ${statusFromDb(proposal.status)}`,
          });
        }
        if (proposal.reviewedAt !== null && proposal.completedAt === null) {
          yield* settleReview(vaultId, proposal);
        }
        return yield* reviewResponse(vaultId, proposal.id);
      });

    const acceptDecision = (vaultId: Uuid, proposal: DbProposal, decision: DbDecision) =>
      Effect.gen(function* () {
        if (decision === "REJECTED") return yield* acceptRejection(vaultId, proposal);
        if (proposal.sourceIncarnationId === null) {
          return yield* new Conflict({
            detail: "This proposal predates source ownership tracking. Submit a new proposal.",
          });
        }
        const { accepted, retired } = yield* acceptApproval(
          vaultId,
          proposal,
          proposal.sourceIncarnationId,
        );
        if (retired !== null) yield* sourceDocuments.cleanupDeletion(vaultId, retired);
        return accepted;
      });

    return {
      createRendered,
      create: (userId, vaultId, input) =>
        Effect.gen(function* () {
          yield* access.requireEditor(userId, vaultId);
          const content = input.content.trim();
          if (content.length === 0) {
            return yield* new BadRequest({ detail: "content required" });
          }
          const contentType = input.content_type?.trim() || "user_suggestion";
          if (contentType === SOURCE_DELETION_CONTENT_TYPE) {
            return yield* new BadRequest({
              detail: "Use the source deletion action to request a deletion",
            });
          }
          const sourceId = newUuid();
          const data = {
            contentType,
            title: input.title?.trim() || null,
            author: input.author?.trim() || null,
            rendered: identifySourceMarkdown(buildDocument(content, contentType), sourceId),
          };
          const proposal = yield* vaultFiles.vault(vaultId).transaction((tx) =>
            Effect.gen(function* () {
              const source = yield* admitSource(
                tx,
                sourceId,
                `raw/${safeSegment(contentType)}/${sourceId}.md`,
              );
              return yield* insertProposal(tx, source, userId, data);
            }),
          );
          return yield* stageProposal(vaultId, proposal, data.rendered);
        }),
      findPendingForDest: (vaultId, destPath) =>
        Effect.gen(function* () {
          const rows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({ proposal: sourceProposals })
              .from(sourceProposals)
              .innerJoin(
                sourceIncarnations,
                eq(sourceIncarnations.id, sourceProposals.sourceIncarnationId),
              )
              .where(
                and(
                  eq(sourceProposals.destPath, destPath),
                  eq(sourceProposals.status, "PENDING"),
                  isNull(sourceIncarnations.deletedAt),
                ),
              )
              .limit(1),
          );
          const row = rows[0];
          return row === undefined
            ? undefined
            : proposalResponse(vaultId, liveProposal(row.proposal));
        }),
      createSourceDeletionRequest: (vaultId, userId, source) =>
        Effect.gen(function* () {
          const existingRows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select()
              .from(sourceProposals)
              .where(
                and(
                  eq(sourceProposals.sourceId, source.id),
                  eq(sourceProposals.sourceIncarnationId, source.incarnationId),
                  eq(sourceProposals.status, "PENDING"),
                ),
              )
              .limit(1),
          );
          const existing = existingRows[0];
          if (existing !== undefined) {
            if (existing.contentType === SOURCE_DELETION_CONTENT_TYPE) {
              return proposalResponse(vaultId, liveProposal(existing));
            }
            return yield* new Conflict({
              detail: "A pending proposal already targets this source",
            });
          }
          const sourceLabel = source.title ?? source.filePath;
          return yield* createRendered(vaultId, source, userId, {
            contentType: SOURCE_DELETION_CONTENT_TYPE,
            title: `Delete source: ${sourceLabel}`,
            author: null,
            rendered: sourceDeletionDocument(source),
          });
        }),
      list: (userId, vaultId, query) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          const where =
            query.status === undefined
              ? undefined
              : eq(sourceProposals.status, statusToDb(query.status));
          const countRows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({ total: sql<number>`count(*)` })
              .from(sourceProposals)
              .where(where),
          );
          const rows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({
                proposal: sourceProposals,
                sourceDeletedAt: sourceIncarnations.deletedAt,
              })
              .from(sourceProposals)
              .leftJoin(
                sourceIncarnations,
                eq(sourceIncarnations.id, sourceProposals.sourceIncarnationId),
              )
              .where(where)
              .orderBy(desc(sourceProposals.createdAt))
              .limit(query.limit)
              .offset(query.offset),
          );
          return pageEnvelope(
            rows.map((row) => proposalOverview(vaultId, row)),
            query,
            yield* oneTotal(countRows),
          );
        }),
      get: (userId, vaultId, proposalId) =>
        Effect.gen(function* () {
          yield* access.requireMember(userId, vaultId);
          const record = yield* getForVault(vaultId, proposalId);
          if (record === undefined) {
            return yield* new NotFound({ detail: "Proposal not found" });
          }
          return proposalResponse(vaultId, record);
        }),
      review: (userId, vaultId, proposalId, input) =>
        Effect.gen(function* () {
          yield* access.requireOwner(userId, vaultId);
          const record = yield* getForVault(vaultId, proposalId);
          if (record === undefined) {
            return yield* new NotFound({ detail: "Proposal not found" });
          }
          const decision: DbDecision = input.status === "approved" ? "APPROVED" : "REJECTED";
          if (record.proposal.status !== "PENDING") {
            return yield* repeatedDecision(vaultId, record, decision);
          }
          const accepted = yield* Effect.result(acceptDecision(vaultId, record.proposal, decision));
          if (Result.isFailure(accepted)) {
            const latest = yield* getForVault(vaultId, proposalId);
            if (latest !== undefined && latest.proposal.status !== "PENDING") {
              return yield* repeatedDecision(vaultId, latest, decision);
            }
            if (latest !== undefined && latest.sourceDeletedAt !== null) {
              return yield* new Conflict({
                detail:
                  "The source this proposal targets was deleted after it was submitted, so it can only be rejected.",
              });
            }
            return yield* accepted.failure;
          }
          yield* settleReview(vaultId, accepted.success);
          return yield* reviewResponse(vaultId, proposalId);
        }),
      reconcileReviewsOnce: () =>
        Effect.gen(function* () {
          let settled = 0;
          for (const db of yield* vaultFiles.all) {
            const rows = yield* db.query((d) =>
              d
                .select()
                .from(sourceProposals)
                .where(
                  and(isNotNull(sourceProposals.reviewedAt), isNull(sourceProposals.completedAt)),
                )
                .orderBy(asc(sourceProposals.reviewedAt))
                .limit(100),
            );
            yield* Effect.forEach(rows, (row) => settleReview(db.vaultId, row), {
              concurrency: 4,
            });
            settled += rows.length;
          }
          return settled;
        }),
    } satisfies ProposalsServiceShape;
  }),
);

export const ProposalReviewReconcilerLoopLive = Layer.effectDiscard(
  Effect.flatMap(ProposalsService, (service) =>
    backgroundLoop({
      failureEvent: "proposal_review.reconciler_tick_failed",
      interval: "1 minute",
      tick: service.reconcileReviewsOnce(),
    }),
  ),
);
