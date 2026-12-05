import { Layer } from "effect";

import { FileIngestBatchesLive, FileIngestBatchReconcilerLoopLive } from "./file-ingest-batches.ts";
import { IngestServiceLive } from "./ingest.ts";
import { ProposalReviewReconcilerLoopLive, ProposalsServiceLive } from "./proposals.ts";
import {
  SourceDeletionReconcilerLoopLive,
  SourceDocumentsServiceLive,
} from "./source-documents.ts";
import { SourcesServiceLive } from "./sources.ts";
import { StagedFileIngestWorkflowLive } from "./staged-file-ingest-workflow.ts";
import { UrlIngestWorkflowLive } from "./url-ingest-workflow.ts";
import { UrlIngestReconcilerLoopLive, UrlIngestServiceLive } from "./url-ingest.ts";
import { UserDocumentsServiceLive } from "./user-documents.ts";

export const SourcesLive = Layer.mergeAll(
  SourcesServiceLive,
  FileIngestBatchesLive,
  UrlIngestServiceLive,
  StagedFileIngestWorkflowLive,
  UrlIngestWorkflowLive,
).pipe(
  Layer.provideMerge(IngestServiceLive),
  Layer.provideMerge(ProposalsServiceLive),
  Layer.provideMerge(Layer.mergeAll(SourceDocumentsServiceLive, UserDocumentsServiceLive)),
);

export const SourcesLoopsLive = Layer.mergeAll(
  FileIngestBatchReconcilerLoopLive,
  UrlIngestReconcilerLoopLive,
  SourceDeletionReconcilerLoopLive,
  ProposalReviewReconcilerLoopLive,
);
