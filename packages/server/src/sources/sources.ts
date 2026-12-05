import { VaultFiles, sourceDocuments } from "@great-minds/database";
import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  type Proposal,
  type SourceDocumentPage,
  type SourceListQuery,
  type SourceQuery,
  type SourceQueryPage,
  type Uuid,
  type Validation,
} from "@great-minds/domain";
import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { Context, Effect, Layer } from "effect";

import { sourceSummary } from "./document-metadata.ts";
import { querySourceRows, sourceTextCondition, tagCondition } from "./source-query.ts";
import { ContentStorage } from "../platform/storage.ts";
import { invalidConfig, readVaultConfig } from "../vaults/vault-config.ts";
import { pageEnvelope, oneTotal } from "../platform/pagination.ts";
import { ProposalsService } from "./proposals.ts";
import { SourceDocumentsService } from "./source-documents.ts";
import { type MemberGrant, type OwnerGrant } from "../vaults/vault-access.ts";

type SourcesServiceShape = {
  readonly listSources: (
    grant: MemberGrant,
    query: SourceListQuery,
  ) => Effect.Effect<SourceDocumentPage, Forbidden>;
  readonly querySources: (
    grant: MemberGrant,
    query: SourceQuery,
  ) => Effect.Effect<SourceQueryPage, BadRequest | Forbidden | Validation>;
  readonly deleteSource: (
    grant: OwnerGrant,
    sourceId: Uuid,
  ) => Effect.Effect<void, BadRequest | Forbidden | NotFound>;
  readonly requestSourceDeletion: (
    grant: MemberGrant,
    sourceId: Uuid,
  ) => Effect.Effect<Proposal, BadRequest | Conflict | Forbidden | NotFound>;
};

export class SourcesService extends Context.Service<SourcesService, SourcesServiceShape>()(
  "@great-minds/server/SourcesService",
) {}

const sourceConditions = (query: SourceListQuery) => {
  const conditions: SQL[] = [];
  if (query.source_type !== undefined && query.source_type !== "") {
    conditions.push(eq(sourceDocuments.sourceType, query.source_type));
  }
  if (query.search !== undefined && query.search !== "") {
    conditions.push(sourceTextCondition(query.search));
  }
  if (query.tag !== undefined && query.tag !== "") {
    conditions.push(tagCondition(query.tag));
  }
  return conditions;
};

export const SourcesServiceLive = Layer.effect(
  SourcesService,
  Effect.gen(function* () {
    const vaultFiles = yield* VaultFiles;
    const sourceDocumentsWrite = yield* SourceDocumentsService;
    const proposals = yield* ProposalsService;
    const storage = yield* ContentStorage;

    return {
      listSources: ({ vaultId }, query) =>
        Effect.gen(function* () {
          const where = and(...sourceConditions(query));
          const countRows = yield* vaultFiles.vault(vaultId).query((d) =>
            d
              .select({ total: sql<number>`count(*)` })
              .from(sourceDocuments)
              .where(where),
          );
          const rows = yield* vaultFiles
            .vault(vaultId)
            .query((d) =>
              d
                .select()
                .from(sourceDocuments)
                .where(where)
                .orderBy(desc(sourceDocuments.updatedAt), sourceDocuments.id)
                .limit(query.limit)
                .offset(query.offset),
            );
          return pageEnvelope(rows.map(sourceSummary), query, yield* oneTotal(countRows));
        }),
      querySources: ({ vaultId }, query) =>
        Effect.gen(function* () {
          const config = yield* readVaultConfig(storage, vaultId).pipe(
            Effect.mapError(invalidConfig),
          );
          const page = yield* querySourceRows(vaultFiles.vault(vaultId), config, query, 50);
          return pageEnvelope(
            page.rows.map(sourceSummary),
            { limit: page.limit, offset: page.offset },
            page.total,
          );
        }),
      deleteSource: ({ vaultId }, sourceId) =>
        Effect.gen(function* () {
          const deleted = yield* sourceDocumentsWrite.deleteSource(vaultId, sourceId);
          if (!deleted) {
            return yield* new NotFound({ detail: "Source not found" });
          }
        }),
      requestSourceDeletion: ({ userId, vaultId, role }, sourceId) =>
        Effect.gen(function* () {
          if (role === "viewer") {
            return yield* new Forbidden({ detail: "Viewers cannot request source deletion" });
          }
          if (role === "owner") {
            return yield* new BadRequest({ detail: "Owners should delete sources directly" });
          }
          if (role !== "editor") {
            return yield* new Forbidden({ detail: "Only editors can request source deletion" });
          }
          const source = yield* sourceDocumentsWrite.getById(vaultId, sourceId);
          if (source === undefined) {
            return yield* new NotFound({ detail: "Source not found" });
          }
          return yield* proposals.createSourceDeletionRequest(vaultId, userId, source);
        }),
    } satisfies SourcesServiceShape;
  }),
);
