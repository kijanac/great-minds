import type { AccountDatabase, VaultFiles } from "@great-minds/database";
import { Effect, Layer } from "effect";
import type { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { AttentionService, AttentionServiceLive } from "./attention.ts";
import { AuthService, AuthServiceLive, SignInCodeRetentionLoopLive } from "./auth.ts";
import { OAuth, OAuthLive, OAuthRetentionLoopLive } from "./oauth.ts";
import { Oidc, OidcLive, OidcRecheckLoopLive } from "./oidc.ts";
import { RunSettlementLoopLive } from "./run-settlement.ts";
import {
  CompileIntentReconcilerLive,
  CompileIntentReconcilerLoopLive,
  CompileWorkflowLive,
} from "./compile-intents.ts";
import { ClockLive, ClockService } from "./clock.ts";
import { CompilePhasesLive } from "./compile-phases.ts";
import { AppConfigLive } from "./config.ts";
import type { AppConfig } from "./config.ts";
import { CostsService, CostsServiceLive } from "./costs.ts";
import { ReplyAdmission, ReplyAdmissionLive } from "./conversation-history/admission.ts";
import { ReplySettlement, ReplySettlementLive } from "./conversation-history/settlement.ts";
import { HistoryStore, type HistoryStoreShape } from "./conversation-history/store.ts";
import { DatabaseFilesLive } from "./db.ts";
import { DocumentsService, DocumentsServiceLive } from "./documents.ts";
import { CostLedgerLive } from "./cost-ledger.ts";
import { EmbeddingsLive, EmbeddingsService } from "./embeddings.ts";
import {
  FileIngestBatchReconcilerLoopLive,
  FileIngestBatches,
  FileIngestBatchesLive,
} from "./file-ingest-batches.ts";
import { IngestService, IngestServiceLive } from "./ingest.ts";
import { JobsService, JobsServiceLive } from "./jobs.ts";
import { CostLookupLive, CostLookupService } from "./llm-costs.ts";
import { LanguageModel, LanguageModelLive } from "./llm.ts";
import { StructuredLogger, StructuredLoggerLive } from "./logging.ts";
import { Mailer, MailerLive } from "./mailer.ts";
import { ParallelSearchLive, ParallelSearchService } from "./parallel.ts";
import { PasskeysService, PasskeysServiceLive } from "./passkeys.ts";
import { PipelineRunsServiceLive } from "./pipeline-runs.ts";
import { ProgressChangesLive } from "./progress-changes.ts";
import {
  ProposalReviewReconcilerLoopLive,
  ProposalsService,
  ProposalsServiceLive,
} from "./proposals.ts";
import { QueryService, QueryServiceLive } from "./query.ts";
import { SearchService, SearchServiceLive } from "./search.ts";
import {
  RepliesService,
  RepliesServiceLive,
  ReplyReconcilerLoopLive,
  ReplyWorkflowLive,
} from "./replies.ts";
import { SessionsService, SessionsServiceLive } from "./sessions.ts";
import { PdfRenderer, PdfRendererLive } from "./publication/pdf.ts";
import { SessionExportsService, SessionExportsServiceLive } from "./publication/service.ts";
import { SharesService, SharesServiceLive } from "./shares.ts";
import {
  SourceDeletionReconcilerLoopLive,
  SourceDocumentsService,
  SourceDocumentsServiceLive,
} from "./source-documents.ts";
import { StagedFileIngestWorkflowLive } from "./staged-file-ingest-workflow.ts";
import { SourcesService, SourcesServiceLive } from "./sources.ts";
import {
  ContentStorage,
  ContentStorageLive,
  HistoryStoreLive,
  ProposalStorage,
  ProposalStorageLive,
  StagedStorage,
  StagedStorageLive,
  StagedUploadGateway,
  StagedUploadGatewayLive,
  StorageBackendLive,
  StorageMaintenanceLoopLive,
} from "./storage.ts";
import { RandomBytesLive, RandomBytesService } from "./random.ts";
import {
  WebSessionRetentionLoopLive,
  WebSessionService,
  WebSessionServiceLive,
} from "./web-sessions.ts";
import { UserDocumentsService, UserDocumentsServiceLive } from "./user-documents.ts";
import { VaultAccessService, VaultAccessServiceLive } from "./vault-access.ts";
import { DeletionReconcilerLoopLive, VaultDeletion, VaultDeletionLive } from "./vault-deletion.ts";
import { VaultMembers, VaultMembersLive } from "./vault-members.ts";
import { VaultsService, VaultsServiceLive } from "./vaults.ts";
import { WikiService, WikiServiceLive } from "./wiki.ts";
import {
  UrlIngestReconcilerLoopLive,
  UrlIngestService,
  UrlIngestServiceLive,
} from "./url-ingest.ts";
import { UrlIngestWorkflowLive } from "./url-ingest-workflow.ts";
import { WorkflowEngineLive } from "./workflow-engine.ts";

export type AppLayerServices =
  | WorkflowEngine
  | AppConfig
  | AccountDatabase
  | VaultFiles
  | ClockService
  | StructuredLogger
  | Mailer
  | WebSessionService
  | VaultAccessService
  | VaultsService
  | VaultMembers
  | VaultDeletion
  | WikiService
  | SourcesService
  | SourceDocumentsService
  | UserDocumentsService
  | ProposalsService
  | IngestService
  | UrlIngestService
  | FileIngestBatches
  | JobsService
  | AttentionService
  | CostsService
  | DocumentsService
  | SessionsService
  | SessionExportsService
  | PdfRenderer
  | SharesService
  | LanguageModel
  | EmbeddingsService
  | CostLookupService
  | ParallelSearchService
  | QueryService
  | SearchService
  | RepliesService
  | ReplyAdmission
  | ReplySettlement
  | HistoryStore
  | ContentStorage
  | StagedStorage
  | StagedUploadGateway
  | ProposalStorage
  | RandomBytesService
  | AuthService
  | PasskeysService
  | OAuth
  | Oidc;

export type AppLayerOverrides = {
  readonly config?: Layer.Layer<AppConfig>;
  readonly workflowEngine?: typeof WorkflowEngineLive;
  readonly decorateHistory?: (histories: HistoryStoreShape) => HistoryStoreShape;
  readonly pdfRenderer?: Layer.Layer<PdfRenderer>;
  readonly clock?: Layer.Layer<ClockService>;
  readonly mailer?: Layer.Layer<Mailer>;
  readonly logger?: Layer.Layer<StructuredLogger>;
  readonly randomBytes?: Layer.Layer<RandomBytesService>;
  readonly languageModel?: Layer.Layer<LanguageModel>;
  readonly embeddings?: Layer.Layer<EmbeddingsService>;
  readonly costLookup?: Layer.Layer<CostLookupService>;
  readonly parallelSearch?: Layer.Layer<ParallelSearchService>;
};

export const makeAppLayers = (overrides: AppLayerOverrides = {}) => {
  const DatabaseLayers = Layer.mergeAll(
    ProgressChangesLive,
    overrides.workflowEngine ?? WorkflowEngineLive,
  ).pipe(Layer.provideMerge(DatabaseFilesLive));
  const InfrastructureLive = Layer.mergeAll(
    DatabaseLayers,
    overrides.clock ?? ClockLive,
    overrides.randomBytes ?? RandomBytesLive,
  ).pipe(
    Layer.provideMerge(overrides.logger ?? StructuredLoggerLive),
    Layer.provideMerge(overrides.config ?? AppConfigLive),
  );

  const HistoriesLive = Layer.effect(
    HistoryStore,
    Effect.map(HistoryStore, (histories) =>
      overrides.decorateHistory === undefined ? histories : overrides.decorateHistory(histories),
    ),
  ).pipe(Layer.provide(HistoryStoreLive));
  const StorageLive = Layer.mergeAll(
    ContentStorageLive,
    StagedStorageLive,
    StagedUploadGatewayLive,
    ProposalStorageLive,
    HistoriesLive,
  ).pipe(Layer.provide(StorageBackendLive));
  const AdaptersLive = Layer.mergeAll(
    StorageLive,
    overrides.mailer ?? MailerLive,
    overrides.pdfRenderer ?? PdfRendererLive,
    overrides.languageModel ?? LanguageModelLive,
    overrides.embeddings ?? EmbeddingsLive.pipe(Layer.provide(CostLedgerLive)),
    overrides.costLookup ?? CostLookupLive,
    overrides.parallelSearch ?? ParallelSearchLive,
  ).pipe(Layer.provideMerge(InfrastructureLive));

  const ServicesLive = Layer.mergeAll(
    RepliesServiceLive,
    SharesServiceLive,
    SessionExportsServiceLive,
    OidcLive,
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(SessionsServiceLive, PasskeysServiceLive)),
    Layer.provideMerge(
      Layer.mergeAll(SourcesServiceLive, IngestServiceLive, JobsServiceLive, AuthServiceLive),
    ),
    Layer.provideMerge(
      Layer.mergeAll(
        ProposalsServiceLive,
        VaultsServiceLive,
        VaultMembersLive,
        VaultDeletionLive,
        WikiServiceLive,
        AttentionServiceLive,
        CostsServiceLive,
        DocumentsServiceLive,
        FileIngestBatchesLive,
        UrlIngestServiceLive,
        CompilePhasesLive,
        ReplyAdmissionLive,
        QueryServiceLive,
      ),
    ),
    Layer.provideMerge(SearchServiceLive),
    Layer.provideMerge(
      Layer.mergeAll(
        VaultAccessServiceLive,
        PipelineRunsServiceLive,
        SourceDocumentsServiceLive,
        UserDocumentsServiceLive,
        WebSessionServiceLive,
        OAuthLive,
        ReplySettlementLive,
      ),
    ),
    Layer.provideMerge(AdaptersLive),
  );

  const AppLive = Layer.mergeAll(
    StagedFileIngestWorkflowLive,
    UrlIngestWorkflowLive,
    CompileWorkflowLive,
    ReplyWorkflowLive,
  ).pipe(Layer.provideMerge(ServicesLive));

  const ReconcilerLoopLive = Layer.mergeAll(
    CompileIntentReconcilerLoopLive,
    RunSettlementLoopLive,
    FileIngestBatchReconcilerLoopLive,
    UrlIngestReconcilerLoopLive,
    ReplyReconcilerLoopLive,
    SourceDeletionReconcilerLoopLive,
    ProposalReviewReconcilerLoopLive,
    DeletionReconcilerLoopLive,
    SignInCodeRetentionLoopLive,
    OAuthRetentionLoopLive,
    WebSessionRetentionLoopLive,
    OidcRecheckLoopLive,
    StorageMaintenanceLoopLive,
  ).pipe(
    Layer.provide(CompileIntentReconcilerLive),
    Layer.provide(StorageBackendLive),
    Layer.provide(AppLive),
  );
  return { app: AppLive, reconcilerLoop: ReconcilerLoopLive } as const;
};

export const makeAppLayer = (overrides: AppLayerOverrides = {}) => makeAppLayers(overrides).app;

export const AppLayerLive = makeAppLayer();
