import { fileIngestFiles, VaultFiles } from "@great-minds/database";
import { FileFingerprint, Uuid } from "@great-minds/domain";
import { and, eq } from "drizzle-orm";
import { Effect, Layer, Option, Redacted, Schema } from "effect";
import * as Activity from "effect/workflow/Activity";

import { AppConfig, type AppConfigShape } from "../../src/platform/config.ts";
import { DatabaseConnectionLive } from "../../src/platform/db.ts";
import { StructuredLogger } from "../../src/platform/logging.ts";
import { PipelineRunsServiceLive } from "../../src/runs/pipeline-runs.ts";
import { identifySourceMarkdown } from "../../src/sources/source-identity.ts";
import { versionedSourceStorage } from "./source-documents.ts";
import {
  SourceDocumentsService,
  SourceDocumentsServiceLive,
} from "../../src/sources/source-documents.ts";
import {
  StagedFileIngestPersistResult,
  StagedFileIngestWorkflow,
  StagedFileIngestWorkflowLive,
} from "../../src/sources/staged-file-ingest-workflow.ts";
import { ContentStorage, StagedStorage } from "../../src/platform/storage.ts";
import { TestWorkflowEngineLive } from "./workflow-engine.ts";

const mode = process.argv[2];
const vaultIdInput = process.argv[3];
const pipelineRunIdInput = process.argv[4];
const hashInput = process.argv[5];

if (
  (mode !== "pause" && mode !== "resume") ||
  vaultIdInput === undefined ||
  pipelineRunIdInput === undefined ||
  hashInput === undefined
) {
  throw new Error("mode, vault id, pipeline run id, and hash are required");
}
const vaultId = Schema.decodeUnknownSync(Uuid)(vaultIdInput);
const pipelineRunId = Schema.decodeUnknownSync(Uuid)(pipelineRunIdInput);
const hash = Schema.decodeUnknownSync(FileFingerprint)(hashInput);

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl.length === 0) {
  throw new Error("DATABASE_URL is required");
}

const config: AppConfigShape = {
  databaseUrl: Redacted.make(databaseUrl),
  jwtSecret: Redacted.make("staged-resume-test-secret"),
  authCodeExpiryMinutes: 10,
  signInMethods: new Set(["passkey", "email"] as const),
  oidc: Option.none(),
  webauthnRpId: "localhost",
  webauthnOrigins: ["http://localhost:5173"],
  webauthnRpName: "Great Minds",
  resendApiKey: Option.none(),
  resendFromEmail: Option.none(),
  dataDir: "/tmp/gm-staged-resume-test",
  storage: {
    kind: "s3",
    endpoint: "http://fake-s3.invalid",
    region: "auto",
    accessKeyId: Redacted.make("test"),
    secretAccessKey: Redacted.make("test"),
    bucket: "test",
  },
  openRouterApiKey: Option.none(),
  openRouterApiUrl: "https://openrouter.ai/api/v1",
  providers: new Map(),
  modelPrices: new Map(),
  parallelApiKey: Option.none(),
  parallelSearchUrl: "https://api.parallel.ai/v1beta/search",
  queryModel: "test",
  queryFallbackModels: ["test"],
  extractModel: "test",
  mapModel: "test",
  reduceModel: "test",
  renderModel: "test",
  queryTemperature: Option.some(0.3),
  extractTemperature: Option.some(0.2),
  mapTemperature: Option.some(0),
  reduceTemperature: Option.none(),
  renderTemperature: Option.none(),
  renderReasoningEffort: Option.none(),
  queryReasoningEffort: Option.none(),
  extractReasoningEffort: Option.none(),
  mapReasoningEffort: Option.none(),
  reduceReasoningEffort: Option.none(),
  compileEnrichConcurrency: 1,
  compileWriteConcurrency: 1,
  compileDeriveRelatedLimit: 20,
  compileEmbedConcurrency: 1,
  pipelineConcurrency: 1,
  embeddingModel: "test",
  embeddingProviders: [],
  embeddingRequestChars: 40_000,
  embeddingTimeoutSeconds: 300,
  corsOrigins: [],
  publicWebUrl: new URL("http://localhost:5173"),
  webDir: Option.none(),
  typstBinary: "typst",
  clientIpHeader: Option.none(),
  allowPrivateUrlFetch: false,
  serverHost: "127.0.0.1",
  serverPort: 0,
};

const ConfigLive = Layer.succeed(AppConfig, config);
const LoggerLive = Layer.succeed(StructuredLogger, {
  info: () => Effect.void,
  warn: () => Effect.void,
  error: () => Effect.void,
});
const StorageLive = Layer.succeed(ContentStorage, {
  ...versionedSourceStorage(new Map()),
  listMarkdown: () => Effect.succeed([]),
  writeText: () => Effect.void,
  deletePath: () => Effect.void,
  clear: () => Effect.void,
});
const StagedStorageLive = Layer.succeed(StagedStorage, {
  readStagedBytes: () => Effect.die(new Error("persist activity replayed unexpectedly")),
  stagedExists: () => Effect.succeed(false),
  deleteStaged: () => Effect.void,
  clearStagedBatch: () => Effect.void,
  clearStagedVault: () => Effect.void,
});
const BaseLive = Layer.mergeAll(
  DatabaseConnectionLive.pipe(Layer.provideMerge(ConfigLive)),
  LoggerLive,
);
const PipelineLive = PipelineRunsServiceLive.pipe(Layer.provideMerge(BaseLive));
const SourceDocumentsLive = SourceDocumentsServiceLive.pipe(
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(BaseLive),
);
const EngineLive = TestWorkflowEngineLive.pipe(Layer.provideMerge(BaseLive));

const PauseAfterPersistLive = StagedFileIngestWorkflow.toLayer(() => {
  const persist = Activity.make({
    name: "staged-file-ingest-persist",
    success: StagedFileIngestPersistResult,
    execute: Effect.gen(function* () {
      const documents = yield* SourceDocumentsService;
      const files = yield* VaultFiles;
      const rows = yield* files.vault(vaultId).query((d) =>
        d
          .select({ id: fileIngestFiles.sourceIncarnationId })
          .from(fileIngestFiles)
          .where(and(eq(fileIngestFiles.batchId, pipelineRunId), eq(fileIngestFiles.hash, hash))),
      );
      const incarnationId = rows[0]?.id;
      if (incarnationId === undefined || incarnationId === null)
        throw new Error("Resume fixture has no accepted source admission");
      const source = yield* documents.admission(vaultId, incarnationId).pipe(Effect.orDie);
      yield* documents
        .write(
          vaultId,
          source,
          identifySourceMarkdown(
            "---\nsource_type: document\n---\n# Persisted before crash",
            source.id,
          ),
          hash,
        )
        .pipe(Effect.orDie);
      return { ingested: 1, skipped: 0, failures: [], cleanupHashes: [hash] };
    }),
  });
  return Effect.gen(function* () {
    const result = yield* persist;
    console.log("STAGED persist journaled");
    yield* Effect.sleep("60 seconds");
    return {
      ingested: result.ingested,
      skipped: result.skipped,
      failed: result.failures.length,
    };
  });
});

const HandlerLive = mode === "pause" ? PauseAfterPersistLive : StagedFileIngestWorkflowLive;
const MainLive = HandlerLive.pipe(
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(StagedStorageLive),
  Layer.provideMerge(EngineLive),
  Layer.provideMerge(BaseLive),
);

const result = await Effect.runPromise(
  StagedFileIngestWorkflow.execute({
    vaultId,
    batchId: pipelineRunId,
    pipelineRunId,
    files: [
      {
        name: "resume.md",
        size: 1,
        hash,
        mimetype: "text/markdown",
        needsCompile: true,
      },
    ],
  }).pipe(Effect.provide(MainLive)),
);
console.log(`STAGED completed ${JSON.stringify(result)}`);
