import { Layer } from "effect";

import { ClockLive, type ClockService } from "./clock.ts";
import { type AppConfig, AppConfigLive } from "./config.ts";
import { CostLedgerLive } from "./cost-ledger.ts";
import { DatabaseFilesLive } from "./db.ts";
import { HttpClientLive } from "./http.ts";
import { NodeFilesLive } from "./node-files.ts";
import { EmbeddingsLive, type EmbeddingsService } from "./embeddings.ts";
import { CostLookupLive, type CostLookupService } from "./llm-costs.ts";
import { type LanguageModel, LanguageModelLive } from "./llm.ts";
import { JsonLoggerLive } from "./logging.ts";
import { type Mailer, MailerLive } from "./mailer.ts";
import { ParallelSearchLive, type ParallelSearchService } from "./parallel.ts";
import { ProgressChangesLive } from "./progress-changes.ts";
import { RandomBytesLive, type RandomBytesService } from "./random.ts";
import {
  ContentStorageLive,
  ProposalStorageLive,
  StagedStorageLive,
  StagedUploadGatewayLive,
  StorageBackendLive,
  StorageMaintenanceLoopLive,
} from "./storage.ts";
import { WorkflowEngineLive } from "./workflow-engine.ts";

export type PlatformOverrides = {
  readonly config?: Layer.Layer<AppConfig>;
  readonly workflowEngine?: typeof WorkflowEngineLive;
  readonly clock?: Layer.Layer<ClockService>;
  readonly mailer?: Layer.Layer<Mailer>;
  readonly logger?: Layer.Layer<never>;
  readonly randomBytes?: Layer.Layer<RandomBytesService>;
  readonly languageModel?: Layer.Layer<LanguageModel>;
  readonly embeddings?: Layer.Layer<EmbeddingsService>;
  readonly costLookup?: Layer.Layer<CostLookupService>;
  readonly parallelSearch?: Layer.Layer<ParallelSearchService>;
};

export const makePlatformLive = (overrides: PlatformOverrides = {}) => {
  const RuntimeLive = Layer.mergeAll(
    Layer.mergeAll(ProgressChangesLive, overrides.workflowEngine ?? WorkflowEngineLive).pipe(
      Layer.provideMerge(DatabaseFilesLive),
    ),
    overrides.clock ?? ClockLive,
    overrides.randomBytes ?? RandomBytesLive,
  ).pipe(
    Layer.provideMerge(overrides.logger ?? JsonLoggerLive),
    Layer.provideMerge(overrides.config ?? AppConfigLive),
    Layer.provideMerge(NodeFilesLive),
  );
  const StorageLive = Layer.mergeAll(
    ContentStorageLive,
    StagedStorageLive,
    StagedUploadGatewayLive,
    ProposalStorageLive,
  ).pipe(Layer.provideMerge(StorageBackendLive));
  return Layer.mergeAll(
    StorageLive,
    overrides.mailer ?? MailerLive,
    overrides.languageModel ?? LanguageModelLive,
    overrides.embeddings ?? EmbeddingsLive.pipe(Layer.provide(CostLedgerLive)),
    overrides.costLookup ?? CostLookupLive,
    overrides.parallelSearch ?? ParallelSearchLive,
  ).pipe(Layer.provide(HttpClientLive), Layer.provideMerge(RuntimeLive));
};

export const PlatformLoopsLive = StorageMaintenanceLoopLive;
