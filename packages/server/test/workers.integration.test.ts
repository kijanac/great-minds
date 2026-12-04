import {
  compileIntents,
  fileIngestBatches,
  fileIngestFiles,
  pipelineRuns,
  sourceDocuments,
  users,
  vaultMemberships,
  vaults,
  AccountDatabase,
  VaultFiles,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Email, type FileFingerprint, Uuid } from "@great-minds/domain";
import { eq, inArray } from "drizzle-orm";
import { Effect, Layer, Option, Redacted, Schema, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as WorkflowEngine from "effect/workflow/WorkflowEngine";
import { beforeEach, describe, expect, it } from "vitest";

import { TestDatabaseLive } from "./fixtures/reply-history-database.ts";

import {
  CompileIntentReconciler,
  CompileIntentReconcilerLive,
  CompileWorkflow,
  CompileWorkflowLive,
} from "../src/compile-intents.ts";
import { phaseFailure, THEMES_RENDER_STEP_LABELS } from "../src/compile-contract.ts";
import { CompilePhases, CompilePhasesLive } from "../src/compile-phases.ts";
import { AppConfig, type AppConfigShape } from "../src/config.ts";
import { ClockLive } from "../src/clock.ts";
import { stagedFileToMarkdown } from "../src/conversion.ts";
import { rawFileHash } from "../src/crypto.ts";
import { DatabaseConnectionLive } from "../src/db.ts";
import { FileIngestBatches, FileIngestBatchesLive } from "../src/file-ingest-batches.ts";
import { EmbeddingsService } from "../src/embeddings.ts";
import { JobsService, JobsServiceLive } from "../src/jobs.ts";
import { LanguageModel, ModelProviderError } from "../src/llm.ts";
import { StructuredLogger } from "../src/logging.ts";
import {
  PipelineRunsService,
  PipelineRunsServiceLive,
  progressSteps,
} from "../src/pipeline-runs.ts";
import { ProgressChangesLive } from "../src/progress-changes.ts";
import { RandomBytesLive } from "../src/random.ts";
import { sourceIdForKey } from "../src/source-identity.ts";
import {
  admitSource,
  SourceDocumentsService,
  SourceDocumentsServiceLive,
} from "../src/source-documents.ts";
import { versionedSourceStorage } from "./fixtures/source-documents.ts";
import {
  StagedFileIngestWorkflow,
  StagedFileIngestWorkflowLive,
} from "../src/staged-file-ingest-workflow.ts";
import { ContentStorage, StagedStorage, StagedUploadGateway } from "../src/storage.ts";
import { LOST_RUN_ERROR, settleRuns } from "../src/run-settlement.ts";
import { VaultAccessServiceLive } from "../src/vault-access.ts";
import { TestWorkflowEngineLive } from "./fixtures/workflow-engine.ts";

const uuid = Schema.decodeUnknownSync(Uuid);

const id = {
  user: uuid("10000000-0000-4000-8000-000000000001"),
  vault: uuid("10000000-0000-4000-8000-000000000002"),
  ingestRun: uuid("10000000-0000-4000-8000-000000000003"),
  compileIntent: uuid("10000000-0000-4000-8000-000000000004"),
  dedupeRun: uuid("10000000-0000-4000-8000-000000000005"),
  isolationRun: uuid("10000000-0000-4000-8000-000000000006"),
  queuedRun: uuid("10000000-0000-4000-8000-000000000007"),
  queuedIntent: uuid("10000000-0000-4000-8000-000000000008"),
  terminalRun: uuid("10000000-0000-4000-8000-000000000009"),
  terminalIntent: uuid("10000000-0000-4000-8000-000000000010"),
  zombieRun: uuid("10000000-0000-4000-8000-000000000011"),
  resumeRun: uuid("10000000-0000-4000-8000-000000000012"),
  renderFailureIntent: uuid("10000000-0000-4000-8000-000000000013"),
  renderFailureRun: uuid("10000000-0000-4000-8000-000000000014"),
  cancelIngestRun: uuid("10000000-0000-4000-8000-000000000016"),
  stagedFailureRun: uuid("10000000-0000-4000-8000-000000000018"),
  replayDecisionRun: uuid("10000000-0000-4000-8000-000000000021"),
  maskedCompileRun: uuid("10000000-0000-4000-8000-000000000019"),
  maskedCompileIntent: uuid("10000000-0000-4000-8000-000000000020"),
  deadCompileRun: uuid("10000000-0000-4000-8000-000000000022"),
  deadCompileIntent: uuid("10000000-0000-4000-8000-000000000023"),
  suspendedCompileRun: uuid("10000000-0000-4000-8000-000000000024"),
  suspendedCompileIntent: uuid("10000000-0000-4000-8000-000000000025"),
  queuedUrlRun: uuid("10000000-0000-4000-8000-000000000026"),
  queuedUrlIntent: uuid("10000000-0000-4000-8000-000000000027"),
  blockingIntent: uuid("10000000-0000-4000-8000-000000000028"),
} as const;

const resumeRunnerPath = fileURLToPath(
  new URL("./fixtures/staged-ingest-resume-runner.ts", import.meta.url),
);

const docxBase64 =
  "UEsDBBQAAAAIAJdr7FzMVIwQ4AAAAJwBAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbH2Qy07DMBBFf8XyFsUTukAIJekCyhJYlA+w7Eli4Zc8bil/z6QtXaDC0r6PM7rd+hC82GMhl2Ivb1UrBUaTrItTL9+3z829XA/d9isjCbZG6uVca34AIDNj0KRSxsjKmErQlZ9lgqzNh54QVm17BybFirE2demQQ/eEo975KjYH/j5hC3qS4vFkXFi91Dl7Z3RlHfbR/qI0Z4Li5NFDs8t0wwYJVwmL8jfgnHvlHYqzKN50qS86sAs+U7Fgk9kFTqr/a67cmcbRGbzkl7ZckkEiHjh4dVGCdvHnfjjOPXwDUEsDBBQAAAAIAJdr7Fw2V97cogAAABgBAAALAAAAX3JlbHMvLnJlbHONzzsOwjAMBuCrRN6pCwNCqGkXhNQVlQNEiZtGNA8l4XV7MjBQxMBo+/dnuekedmY3isl4x2Fd1cDISa+M0xzOw3G1g65tTjSLXBJpMiGxsuIShynnsEdMciIrUuUDuTIZfbQilzJqDEJehCbc1PUW46cBS5P1ikPs1RrY8Az0j+3H0Ug6eHm15PKPE1+JIouoKXO4+6hQvdtVYQHbBhcvti9QSwMEFAAAAAgAl2vsXFw+jciZAAAAzwAAABEAAAB3b3JkL2RvY3VtZW50LnhtbEWOSQ7CMAxFrxJlT1NYIFR12CBOAAfIRBupsSMnpfT2JEWIzbOsbz3/dnj7mb0sRYfQ8WNVc2ZBo3Ewdvxxvx0ufOjbtTGoF28hsXwPsVk7PqUUGiGinqyXscJgIWdPJC9TXmkUK5IJhNrGmHV+Fqe6PgsvHfCiVGi2MkMBFaT+upBUs2XKgaSN/b62ooSFtDPs/ArEv1z/AVBLAQIUAxQAAAAIAJdr7FzMVIwQ4AAAAJwBAAATAAAAAAAAAAAAAACAAQAAAABbQ29udGVudF9UeXBlc10ueG1sUEsBAhQDFAAAAAgAl2vsXDZX3tyiAAAAGAEAAAsAAAAAAAAAAAAAAIABEQEAAF9yZWxzLy5yZWxzUEsBAhQDFAAAAAgAl2vsXFw+jciZAAAAzwAAABEAAAAAAAAAAAAAAIAB3AEAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAADAAMAuQAAAKQCAAAAAA==";

const databaseUrl = () => {
  const value = process.env.DATABASE_URL;
  if (value === undefined || value.length === 0) {
    throw new Error("DATABASE_URL is required for integration tests");
  }
  return value;
};

const resetJournal = () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const table of ["cluster_messages", "cluster_replies", "cluster_migrations"]) {
        yield* sql.unsafe(`drop table if exists ${table}`);
      }
    }).pipe(Effect.provide(TestDatabaseLive)),
  );

const config: AppConfigShape = {
  databaseUrl: Redacted.make(databaseUrl()),
  jwtSecret: Redacted.make("worker-test-secret"),
  authCodeExpiryMinutes: 10,
  signInMethods: new Set(["passkey", "email"] as const),
  oidc: Option.none(),
  webauthnRpId: "localhost",
  webauthnOrigins: ["http://localhost:5173"],
  webauthnRpName: "Great Minds",
  resendApiKey: Option.none(),
  resendFromEmail: Option.none(),
  dataDir: "/tmp/gm-worker-test",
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

const staged = new Map<FileFingerprint, Uint8Array>();
const written = new Map<string, string>();
const deleted: FileFingerprint[] = [];
const readDefects = new Set<FileFingerprint>();
const deleteDefects = new Set<FileFingerprint>();
const writeDefects = new Set<string>();
const logEvents: { readonly event: string; readonly fields: Record<string, unknown> }[] = [];

const stageBytes = (bytes: Uint8Array) => {
  const hash = rawFileHash(bytes);
  staged.set(hash, bytes);
  return hash;
};

const testFingerprint = (character: string) => character.repeat(64) as FileFingerprint;

let stagedReads = 0;
let readPause:
  | {
      readonly hash: FileFingerprint;
      readonly started: Promise<void>;
      readonly signalStarted: () => void;
      readonly released: Promise<void>;
      readonly release: () => void;
    }
  | undefined;

const pauseStagedRead = (hash: FileFingerprint) => {
  let signalStarted = () => {};
  let release = () => {};
  const pause = {
    hash,
    started: new Promise<void>((resolve) => {
      signalStarted = resolve;
    }),
    signalStarted: () => signalStarted(),
    released: new Promise<void>((resolve) => {
      release = resolve;
    }),
    release: () => release(),
  };
  readPause = pause;
  return pause;
};

const TestLoggerLive = Layer.succeed(StructuredLogger, {
  info: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
  warn: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
  error: (event, fields) => Effect.sync(() => logEvents.push({ event, fields })),
});

const writeSourceFile = (path: string, content: string) => {
  if (writeDefects.has(path)) throw { _tag: "S3WriteDefect", detail: `write rejected for ${path}` };
  written.set(path, content);
};

const StorageLive = Layer.succeed(ContentStorage, {
  ...versionedSourceStorage(written, writeSourceFile),
  listMarkdown: () => Effect.succeed([]),
  writeText: (_vaultId, path, content) => Effect.sync(() => writeSourceFile(path, content)),
  deletePath: () => Effect.void,
  clear: () => Effect.void,
});

const StagedStorageLive = Layer.succeed(StagedStorage, {
  readStagedBytes: (_vaultId, _batchId, hash) => {
    stagedReads += 1;
    if (readPause?.hash === hash) {
      const pause = readPause;
      pause.signalStarted();
      return Effect.promise(async () => {
        await pause.released;
        const bytes = staged.get(hash);
        if (bytes === undefined) throw new Error(`missing staged object ${hash}`);
        return bytes;
      });
    }
    if (readDefects.has(hash)) {
      const error = new Error(`read exploded for ${hash}`);
      error.name = "ReadStorageDefect";
      return Effect.die(error);
    }
    const bytes = staged.get(hash);
    return bytes === undefined
      ? Effect.die(new Error(`missing staged object ${hash}`))
      : Effect.succeed(bytes);
  },
  stagedExists: (_vaultId, _batchId, hash) => Effect.succeed(staged.has(hash)),
  deleteStaged: (_vaultId, _batchId, hash) => {
    if (deleteDefects.has(hash)) {
      const error = new Error(`delete exploded for ${hash}`);
      error.name = "DeleteStorageDefect";
      return Effect.die(error);
    }
    return Effect.sync(() => deleted.push(hash)).pipe(Effect.asVoid);
  },
  clearStagedBatch: () => Effect.void,
  clearStagedVault: () => Effect.void,
});

const StagedUploadGatewayLive = Layer.succeed(StagedUploadGateway, {
  kind: "presigned",
  prepare: (_vaultId, _batchId, files) =>
    Effect.succeed(
      files.map((file) => ({
        hash: file.hash,
        transport: "presigned" as const,
        url: `https://uploads.test/${file.hash}`,
      })),
    ),
});

const ConfigLive = Layer.succeed(AppConfig, config);
const BaseLive = Layer.mergeAll(
  DatabaseConnectionLive.pipe(Layer.provideMerge(ConfigLive)),
  TestLoggerLive,
  ClockLive,
  RandomBytesLive,
);
const PipelineLive = PipelineRunsServiceLive.pipe(Layer.provideMerge(BaseLive));
const VaultAccessLive = VaultAccessServiceLive.pipe(Layer.provideMerge(BaseLive));
const EmbeddingsLive = Layer.succeed(EmbeddingsService, { embed: () => Effect.succeed([]) });
const LanguageModelLive = Layer.succeed(LanguageModel, {
  streamChat: () => Stream.empty,
  complete: () => Effect.fail(new ModelProviderError({ message: "unexpected compile LLM call" })),
});
const SourceDocumentsLive = SourceDocumentsServiceLive.pipe(
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(BaseLive),
);
const CompilePhasesLiveLayer = CompilePhasesLive.pipe(
  Layer.provideMerge(LanguageModelLive),
  Layer.provideMerge(EmbeddingsLive),
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(BaseLive),
);
const EngineLive = TestWorkflowEngineLive.pipe(Layer.provideMerge(BaseLive));
const WorkflowHandlersLive = Layer.mergeAll(StagedFileIngestWorkflowLive, CompileWorkflowLive).pipe(
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(CompilePhasesLiveLayer),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(StagedStorageLive),
  Layer.provideMerge(EngineLive),
  Layer.provideMerge(BaseLive),
);
const WorkflowsLive = WorkflowHandlersLive.pipe(Layer.provideMerge(EngineLive));
const FileIngestBatchesLiveLayer = FileIngestBatchesLive.pipe(
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(StagedStorageLive),
  Layer.provideMerge(StagedUploadGatewayLive),
  Layer.provideMerge(VaultAccessLive),
  Layer.provideMerge(WorkflowsLive),
  Layer.provideMerge(BaseLive),
);
const ReconcilerLive = CompileIntentReconcilerLive.pipe(
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(WorkflowsLive),
  Layer.provideMerge(BaseLive),
);
const JobsLive = JobsServiceLive.pipe(
  Layer.provide(ProgressChangesLive),
  Layer.provideMerge(FileIngestBatchesLiveLayer),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(VaultAccessLive),
  Layer.provideMerge(BaseLive),
);
const TestLive = Layer.mergeAll(ReconcilerLive, JobsLive, FileIngestBatchesLiveLayer).pipe(
  Layer.provideMerge(WorkflowsLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(SourceDocumentsLive),
  Layer.provideMerge(StorageLive),
  Layer.provideMerge(StagedStorageLive),
  Layer.provideMerge(BaseLive),
);

const RenderFailurePhasesLive = Layer.effect(
  CompilePhases,
  Effect.gen(function* () {
    const pipeline = yield* PipelineRunsService;
    return {
      archiveTransitions: () => Effect.void,
      ingest: () => Effect.void,
      extract: () => Effect.void,
      abstract: () =>
        Effect.succeed([
          {
            topicId: uuid("10000000-0000-4000-8000-000000000015"),
            slug: "render-failure",
            title: "Render failure",
            description: "Pins the last emitted render progress snapshot.",
            subsumedIdeaIds: [],
          },
        ]),
      derive: () => Effect.void,
      render: (_vaultId, runId) =>
        Effect.gen(function* () {
          yield* pipeline.updateProgress(
            id.vault,
            runId,
            "render",
            "progress",
            progressSteps(THEMES_RENDER_STEP_LABELS, "link_articles", {
              completed: new Set(["write_articles"]),
              counts: { write_articles: [1, 1], link_articles: [0, 1] },
            }),
          );
          return yield* Effect.die(new Error("forced render seam"));
        }),
      publish: () => Effect.die("publish unexpectedly reached"),
    };
  }),
);
const RenderFailureHandlersLive = CompileWorkflowLive.pipe(
  Layer.provideMerge(RenderFailurePhasesLive),
  Layer.provideMerge(PipelineLive),
  Layer.provideMerge(EngineLive),
  Layer.provideMerge(BaseLive),
);
const RenderFailureLive = Layer.mergeAll(
  RenderFailureHandlersLive.pipe(Layer.provideMerge(EngineLive)),
  PipelineLive,
  BaseLive,
);

const run = <A>(
  effect: Effect.Effect<
    A,
    unknown,
    | AccountDatabase
    | VaultFiles
    | CompileIntentReconciler
    | JobsService
    | FileIngestBatches
    | SourceDocumentsService
    | PipelineRunsService
    | StructuredLogger
    | WorkflowEngine.WorkflowEngine
  >,
) => Effect.runPromise(effect.pipe(Effect.provide(TestLive)));

const acceptStaged = (payload: Parameters<typeof StagedFileIngestWorkflow.execute>[0]) =>
  Effect.gen(function* () {
    const db = yield* testDb;
    yield* db.vault(id.vault).transaction((tx) =>
      Effect.gen(function* () {
        const created = yield* tx
          .insert(fileIngestBatches)
          .values({
            id: payload.batchId,
            createdBy: id.user,
            status: "processing",
            expiresAt: new Date(),
            committedAt: new Date(),
          })
          .onConflictDoNothing()
          .returning({ id: fileIngestBatches.id });
        if (created.length === 0) return;
        for (const [position, file] of payload.files.entries()) {
          const sourceId = sourceIdForKey(payload.vaultId, `upload:${file.hash}`);
          const source = yield* admitSource(
            tx,
            payload.vaultId,
            sourceId,
            `raw/docs/${sourceId}.md`,
          );
          yield* tx.insert(fileIngestFiles).values({
            batchId: payload.batchId,
            position,
            ...file,
            sourceIncarnationId: source.incarnationId,
            status: "processing",
          });
        }
      }),
    );
  });

const executeStaged = <const Discard extends boolean = false>(
  payload: Parameters<typeof StagedFileIngestWorkflow.execute>[0],
  options?: { readonly discard?: Discard },
) =>
  Effect.gen(function* () {
    yield* acceptStaged(payload);
    return yield* StagedFileIngestWorkflow.execute(payload, options);
  });

const reconcileUntilSatisfied = (
  reconciler: CompileIntentReconciler["Service"],
  timeoutMs = 5_000,
) =>
  Effect.gen(function* () {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const result = yield* reconciler.reconcileOnce();
      if (result.satisfied > 0) {
        return result;
      }
      yield* Effect.sleep("25 millis");
    }
    throw new Error(`compile intent was not satisfied within ${timeoutMs}ms`);
  });

const startResumeRunner = (mode: "pause" | "resume", runId: Uuid, hash: FileFingerprint) =>
  spawn(
    process.execPath,
    ["--experimental-strip-types", resumeRunnerPath, mode, id.vault, runId, hash],
    {
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...process.env, DATABASE_URL: databaseUrl() },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

const waitForRunnerOutput = (
  child: ReturnType<typeof startResumeRunner>,
  marker: string,
  timeoutMs = 20_000,
) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Timed out waiting for ${marker}. Output:\n${output}`));
    }, timeoutMs);
    const onData = (chunk: Buffer) => {
      output += chunk.toString("utf8");
      if (output.includes(marker)) {
        clearTimeout(timeout);
        resolve(output);
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      reject(new Error(`Runner exited (${String(code)}/${String(signal)}). Output:\n${output}`));
    });
  });

const waitForRunnerExit = (child: ReturnType<typeof startResumeRunner>, timeoutMs = 20_000) =>
  new Promise<{ readonly output: string; readonly code: number | null }>((resolve, reject) => {
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Runner did not exit. Output:\n${output}`));
    }, timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timeout);
      resolve({ output, code });
    });
  });

const seed = () =>
  run(
    Effect.gen(function* () {
      const db = yield* testDb;
      yield* db.reset;
      yield* db.account
        .write((d) =>
          d.insert(users).values({ id: id.user, email: Email.make("worker@example.com") }),
        )
        .pipe(Effect.orDie);
      yield* db.vault(id.vault).transaction((tx) =>
        Effect.gen(function* () {
          yield* tx.insert(vaults).values({
            id: id.vault,
            name: "Worker Vault",
            ownerId: id.user,
          });
          yield* tx.insert(vaultMemberships).values({
            id: uuid("10000000-0000-4000-8000-000000000017"),
            vaultId: id.vault,
            userId: id.user,
            role: "EDITOR",
          });
        }),
      );
      yield* db
        .vault(id.vault)
        .write((d) =>
          d.insert(pipelineRuns).values({
            id: id.ingestRun,
            vaultId: id.vault,
            trigger: "staged_files",
            status: "pending",
            currentPhase: "",
            phaseStatus: "",
          }),
        )
        .pipe(Effect.orDie);
    }),
  );

describe("M4.2 durable workers", () => {
  beforeEach(async () => {
    await resetJournal();
    staged.clear();
    written.clear();
    deleted.length = 0;
    readDefects.clear();
    deleteDefects.clear();
    writeDefects.clear();
    readPause = undefined;
    stagedReads = 0;
    logEvents.length = 0;
    await seed();
  });

  it("decodes CSV, JSON, and XML staged files as UTF-8 text", async () => {
    expect(
      await Effect.runPromise(
        stagedFileToMarkdown(Buffer.from("name,value\nalpha,1"), "data.csv", "text/csv"),
      ),
    ).toBe("name,value\nalpha,1");
    expect(
      await Effect.runPromise(
        stagedFileToMarkdown(Buffer.from('{"alpha":1}'), "data.json", "application/json"),
      ),
    ).toBe('{"alpha":1}');
    expect(
      await Effect.runPromise(
        stagedFileToMarkdown(Buffer.from("<alpha>1</alpha>"), "data.xml", "application/xml"),
      ),
    ).toBe("<alpha>1</alpha>");
  });

  it("maps timeout and non-Error defects to descriptive compile failures", async () => {
    const timeout = await Effect.runPromise(
      Effect.result(Effect.never.pipe(Effect.timeout("1 millis"))),
    );
    expect(timeout._tag).toBe("Failure");
    if (timeout._tag === "Failure") {
      expect(phaseFailure("ingest", timeout.failure)).toMatchObject({
        errorType: "TimeoutError",
        message: expect.stringContaining("timed out"),
      });
    }
    expect(
      phaseFailure("ingest", {
        _tag: "S3ListDefect",
        message: undefined,
        detail: "list request stalled",
      }),
    ).toMatchObject({
      errorType: "S3ListDefect",
      message: "list request stalled",
    });
  });

  it("reconciles a committed ingest batch after the dispatch process dies", async () => {
    const bytes = Buffer.from("# Recovered batch\n\nThe durable outbox dispatches this file.");
    const hash = stageBytes(bytes);

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .update(pipelineRuns)
              .set({
                status: "running",
                currentPhase: "source_ingest",
                phaseStatus: "progress",
                activeTaskId: id.ingestRun,
                activeTaskType: "staged_file_ingest",
                updatedAt: new Date(0),
              })
              .where(eq(pipelineRuns.id, id.ingestRun)),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(fileIngestBatches).values({
              id: id.ingestRun,
              createdBy: id.user,
              status: "processing",
              expiresAt: new Date(Date.now() + 60_000),
              committedAt: new Date(),
            }),
          )
          .pipe(Effect.orDie);
        yield* db.vault(id.vault).transaction((tx) =>
          Effect.gen(function* () {
            const sourceId = sourceIdForKey(id.vault, `upload:${hash}`);
            const source = yield* admitSource(tx, id.vault, sourceId, `raw/docs/${sourceId}.md`);
            yield* tx.insert(fileIngestFiles).values({
              sourceIncarnationId: source.incarnationId,
              batchId: id.ingestRun,
              position: 0,
              hash,
              name: "recovered.md",
              size: bytes.length,
              mimetype: "text/markdown",
              needsCompile: true,
              status: "processing",
            });
          }),
        );

        const recovered = yield* settleRuns;
        const batches = yield* FileIngestBatches;
        const reconciled = yield* batches.reconcileOnce();
        const deadline = Date.now() + 5_000;
        while (Date.now() < deadline) {
          const rows = yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.ingestRun)),
            )
            .pipe(Effect.orDie);
          if (rows[0]?.status === "completed" || rows[0]?.status === "failed") {
            return { recovered, reconciled, batch: rows[0] };
          }
          yield* Effect.sleep("25 millis");
        }
        throw new Error("reconciled file ingest did not finish");
      }),
    );

    expect(state.recovered).not.toContain(id.ingestRun);
    expect(state.reconciled.dispatched).toBe(1);
    expect(state.batch).toMatchObject({ status: "completed", error: null });
    expect(written.size).toBe(1);
    expect(deleted).toEqual([hash]);
  }, 30_000);

  it("preserves the compile decision when a source write outlives its activity journal", async () => {
    const bytes = Buffer.from("# Replay decision\n\nThe source already exists on activity retry.");
    const hash = stageBytes(bytes);
    const file = {
      name: "replay.md",
      size: bytes.length,
      hash,
      mimetype: "text/markdown",
      needsCompile: true,
    };

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        const first = yield* executeStaged({
          vaultId: id.vault,
          batchId: id.ingestRun,
          pipelineRunId: id.ingestRun,
          files: [file],
        });
        yield* db
          .vault(id.vault)
          .write((d) => d.delete(compileIntents))
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.replayDecisionRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
        const replay = yield* executeStaged({
          vaultId: id.vault,
          batchId: id.replayDecisionRun,
          pipelineRunId: id.replayDecisionRun,
          files: [file],
        });
        const intents = yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(compileIntents)
              .where(eq(compileIntents.pipelineRunId, id.replayDecisionRun)),
          )
          .pipe(Effect.orDie);
        return { first, replay, intents };
      }),
    );

    expect(state.first).toEqual({ ingested: 1, skipped: 0, failed: 0 });
    expect(state.replay).toEqual({ ingested: 1, skipped: 0, failed: 0 });
    expect(state.intents).toHaveLength(1);
  }, 30_000);

  it("does not re-admit an accepted upload into a replacement lifetime", async () => {
    const bytes = Buffer.from("# Accepted before deletion");
    const hash = stageBytes(bytes);
    const sourceId = sourceIdForKey(id.vault, `upload:${hash}`);
    const path = `raw/docs/${sourceId}.md`;
    const payload = {
      vaultId: id.vault,
      batchId: id.ingestRun,
      pipelineRunId: id.ingestRun,
      files: [
        {
          name: "accepted.md",
          size: bytes.length,
          hash,
          mimetype: "text/markdown",
          needsCompile: true,
        },
      ],
    };
    const state = await run(
      Effect.gen(function* () {
        const sources = yield* SourceDocumentsService;
        const db = yield* testDb;
        const original = yield* sources.admit(id.vault, sourceId, path);
        yield* sources.write(original, bytes.toString(), hash);
        yield* acceptStaged(payload);
        yield* sources.deleteSource(id.vault, sourceId);
        const replacement = yield* sources.admit(id.vault, sourceId, path);
        yield* sources.write(replacement, "# Replacement body", null);
        const stored = written.get(path);
        readDefects.add(hash);
        const result = yield* executeStaged(payload);
        return {
          original,
          replacement,
          result,
          stored,
          files: yield* db.vault(id.vault).query((tx) => tx.select().from(fileIngestFiles)),
          source: yield* sources.getById(id.vault, sourceId),
          intents: yield* db.vault(id.vault).query((tx) => tx.select().from(compileIntents)),
        };
      }),
    );
    expect(state.result).toEqual({ ingested: 0, skipped: 0, failed: 1 });
    expect(state.files).toEqual([
      expect.objectContaining({
        sourceIncarnationId: state.original.incarnationId,
        status: "failed",
      }),
    ]);
    expect(state.source?.incarnationId).toBe(state.replacement.incarnationId);
    expect(state.replacement.incarnationId).not.toBe(state.original.incarnationId);
    expect(written.get(path)).toBe(state.stored);
    expect(state.intents).toEqual([]);
    expect(logEvents).toContainEqual({
      event: "staged_file_ingest.fetch_failed",
      fields: expect.objectContaining({ file_name: "accepted.md", error_type: "Conflict" }),
    });
  });

  it("keeps every coalesced staged run in sync with its shared compile", async () => {
    const bytes = Buffer.from(
      "# Concurrent duplicate\n\nBoth batches accepted these exact bytes before compile dispatch.",
    );
    const hash = stageBytes(bytes);
    const file = {
      name: "duplicate.md",
      size: bytes.length,
      hash,
      mimetype: "text/markdown",
      needsCompile: true,
    };

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.dedupeRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);

        const first = yield* executeStaged({
          vaultId: id.vault,
          batchId: id.ingestRun,
          pipelineRunId: id.ingestRun,
          files: [file],
        });
        const second = yield* executeStaged({
          vaultId: id.vault,
          batchId: id.dedupeRun,
          pipelineRunId: id.dedupeRun,
          files: [file],
        });

        const reconciler = yield* CompileIntentReconciler;
        yield* reconcileUntilSatisfied(reconciler);
        return {
          first,
          second,
          documents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(sourceDocuments))
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(compileIntents))
            .pipe(Effect.orDie),
          runs: yield* db
            .vault(id.vault)
            .query((d) =>
              d
                .select()
                .from(pipelineRuns)
                .where(inArray(pipelineRuns.id, [id.ingestRun, id.dedupeRun])),
            )
            .pipe(Effect.orDie),
        };
      }),
    );

    expect(state.first).toEqual({ ingested: 1, skipped: 0, failed: 0 });
    expect(state.second).toEqual({ ingested: 1, skipped: 0, failed: 0 });
    expect(state.documents).toHaveLength(1);
    expect(state.intents).toHaveLength(1);
    expect(state.runs).toHaveLength(2);
    expect(new Set(state.runs.map((run) => run.compileIntentId))).toEqual(
      new Set([state.intents[0]!.id]),
    );
    expect(state.runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: id.ingestRun,
          status: "completed",
          currentPhase: "publish",
          phaseStatus: "completed",
        }),
        expect.objectContaining({
          id: id.dedupeRun,
          status: "completed",
          currentPhase: "publish",
          phaseStatus: "completed",
        }),
      ]),
    );
  }, 30_000);

  it("cancels every run coalesced onto a pending compile intent", async () => {
    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .update(pipelineRuns)
              .set({
                status: "running",
                currentPhase: "source_ingest",
                phaseStatus: "completed",
                compileIntentId: id.queuedIntent,
              })
              .where(eq(pipelineRuns.id, id.ingestRun)),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.dedupeRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "running",
              currentPhase: "source_ingest",
              phaseStatus: "completed",
              compileIntentId: id.queuedIntent,
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({
              id: id.queuedIntent,
              vaultId: id.vault,
              pipelineRunId: id.ingestRun,
            }),
          )
          .pipe(Effect.orDie);

        const jobs = yield* JobsService;
        yield* jobs.cancelCompile(id.user, id.vault, id.dedupeRun);
        const reconciler = yield* CompileIntentReconciler;
        const reconciled = yield* reconciler.reconcileOnce();
        return {
          reconciled,
          runs: yield* db
            .vault(id.vault)
            .query((d) =>
              d
                .select()
                .from(pipelineRuns)
                .where(inArray(pipelineRuns.id, [id.ingestRun, id.dedupeRun])),
            )
            .pipe(Effect.orDie),
          intent: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(compileIntents).where(eq(compileIntents.id, id.queuedIntent)),
            )
            .pipe(Effect.orDie))[0],
        };
      }),
    );

    expect(state.reconciled.dispatched).toBe(0);
    expect(state.runs).toHaveLength(2);
    expect(new Set(state.runs.map((run) => run.status))).toEqual(new Set(["cancelled"]));
    expect(state.intent?.dispatchedAt).not.toBeNull();
    expect(state.intent?.satisfiedAt).not.toBeNull();
  });

  it("cancels a mid-flight staged ingest workflow before it can write documents", async () => {
    const hash = stageBytes(Buffer.from("# Must not persist\n\nCancellation wins."));
    const pause = pauseStagedRead(hash);

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.cancelIngestRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "running",
              currentPhase: "source_ingest",
              phaseStatus: "started",
              activeTaskId: id.cancelIngestRun,
              activeTaskType: "staged_file_ingest",
            }),
          )
          .pipe(Effect.orDie);
        yield* executeStaged(
          {
            vaultId: id.vault,
            batchId: id.cancelIngestRun,
            pipelineRunId: id.cancelIngestRun,
            files: [
              {
                name: "cancel.md",
                size: staged.get(hash)!.length,
                hash,
                mimetype: "text/markdown",
                needsCompile: true,
              },
            ],
          },
          { discard: true },
        );
        yield* Effect.promise(() => pause.started);
        const jobs = yield* JobsService;
        yield* jobs.cancelCompile(id.user, id.vault, id.cancelIngestRun);
        const executionId = yield* StagedFileIngestWorkflow.executionId({
          vaultId: id.vault,
          batchId: id.cancelIngestRun,
          pipelineRunId: id.cancelIngestRun,
          files: [],
        });
        let stoppedWhilePaused = false;
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline && !stoppedWhilePaused) {
          stoppedWhilePaused = Option.isSome(yield* StagedFileIngestWorkflow.poll(executionId));
          if (!stoppedWhilePaused) yield* Effect.sleep("25 millis");
        }
        yield* Effect.sync(pause.release);
        yield* Effect.sleep("100 millis");
        return {
          stoppedWhilePaused,
          run: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.cancelIngestRun)),
            )
            .pipe(Effect.orDie))[0],
          documents: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(sourceDocuments).where(eq(sourceDocuments.vaultId, id.vault)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );

    expect(state.stoppedWhilePaused).toBe(true);
    expect(state.run).toMatchObject({ status: "cancelled", phaseStatus: "failed" });
    expect(state.documents).toHaveLength(0);
    expect(written.size).toBe(0);
  }, 30_000);

  it("ends a staged ingest cancelled only in the database without retrying", async () => {
    const hash = stageBytes(Buffer.from("# Cancelled in the database\n\nNo retries."));
    const pause = pauseStagedRead(hash);
    const payload = {
      vaultId: id.vault,
      batchId: id.cancelIngestRun,
      pipelineRunId: id.cancelIngestRun,
      files: [
        {
          name: "db-cancel.md",
          size: staged.get(hash)!.length,
          hash,
          mimetype: "text/markdown",
          needsCompile: true,
        },
      ],
    };
    const result = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.cancelIngestRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "running",
              currentPhase: "source_ingest",
              phaseStatus: "started",
            }),
          )
          .pipe(Effect.orDie);
        yield* executeStaged(payload, { discard: true });
        yield* Effect.promise(() => pause.started);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .update(pipelineRuns)
              .set({ status: "cancelled" })
              .where(eq(pipelineRuns.id, id.cancelIngestRun)),
          )
          .pipe(Effect.orDie);
        yield* Effect.sync(pause.release);
        const executionId = yield* StagedFileIngestWorkflow.executionId(payload);
        for (;;) {
          const polled = yield* StagedFileIngestWorkflow.poll(executionId);
          if (Option.isSome(polled)) return polled.value;
          yield* Effect.sleep("25 millis");
        }
      }).pipe(Effect.timeout("5 seconds")),
    );
    expect(result).toMatchObject({ _tag: "Complete", exit: { _tag: "Failure" } });
    expect(stagedReads).toBe(1);
    expect(written.size).toBe(0);
    expect(logEvents.map((event) => event.event)).not.toContain("staged_file_ingest.failed");
  });

  it("keeps and compiles valid staged files and names the file that cannot convert", async () => {
    const docxHash = stageBytes(Buffer.from(docxBase64, "base64"));
    const textHash = stageBytes(Buffer.from("# Durable text\n\nWorker content."));
    const badHash = stageBytes(Buffer.from([0, 1, 2]));

    const result = await run(
      executeStaged({
        vaultId: id.vault,
        batchId: id.ingestRun,
        pipelineRunId: id.ingestRun,
        files: [
          {
            name: "binary.docx",
            size: staged.get(docxHash)!.length,
            hash: docxHash,
            mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            needsCompile: true,
          },
          {
            name: "notes.md",
            size: staged.get(textHash)!.length,
            hash: textHash,
            mimetype: "text/markdown",
            needsCompile: true,
          },
          {
            name: "bad.bin",
            size: 3,
            hash: badHash,
            mimetype: "application/octet-stream",
            needsCompile: true,
          },
        ],
      }),
    );
    expect(result).toEqual({ ingested: 2, skipped: 0, failed: 1 });
    const docxSourceId = sourceIdForKey(id.vault, `upload:${docxHash}`);
    expect(written.get(`raw/docs/${docxSourceId}.md`)).toContain("Durable binary document");
    expect(deleted.sort()).toEqual([badHash, docxHash, textHash].sort());

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          documents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(sourceDocuments))
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(compileIntents))
            .pipe(Effect.orDie),
          pipeline: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.ingestRun)))
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(rows.documents).toHaveLength(2);
    expect(rows.intents).toHaveLength(1);
    expect(rows.pipeline[0]).toMatchObject({
      currentPhase: "source_ingest",
      phaseStatus: "completed",
      status: "running",
      error: null,
      compileIntentId: rows.intents[0]?.id,
    });
    expect(rows.pipeline[0]?.warnings).toEqual([
      {
        phase: "read_files",
        message: "of 3 files could not be added",
        count: 1,
        items: ["bad.bin: The file could not be read or converted"],
      },
    ]);

    const dedupe = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.dedupeRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
        return yield* executeStaged({
          vaultId: id.vault,
          batchId: id.dedupeRun,
          pipelineRunId: id.dedupeRun,
          files: [
            {
              name: "binary.docx",
              size: staged.get(docxHash)!.length,
              hash: docxHash,
              mimetype: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              needsCompile: false,
            },
            {
              name: "notes.md",
              size: staged.get(textHash)!.length,
              hash: textHash,
              mimetype: "text/markdown",
              needsCompile: false,
            },
          ],
        });
      }),
    );
    expect(dedupe).toEqual({ ingested: 0, skipped: 2, failed: 0 });
    const dedupeState = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          intents: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(compileIntents).where(eq(compileIntents.pipelineRunId, id.dedupeRun)),
            )
            .pipe(Effect.orDie),
          run: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.dedupeRun)))
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(dedupeState.intents).toHaveLength(0);
    expect(dedupeState.run[0]).toMatchObject({
      status: "completed",
      currentPhase: "source_ingest",
    });
  }, 30_000);

  it("sets aside a staged file that cannot be read and still compiles the rest", async () => {
    const readFailureHash = testFingerprint("d");
    const cleanupFailureHash = stageBytes(
      Buffer.from("# Cleanup survives\n\nPersist this source."),
    );
    readDefects.add(readFailureHash);
    deleteDefects.add(cleanupFailureHash);

    const result = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.isolationRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
        return yield* executeStaged({
          vaultId: id.vault,
          batchId: id.isolationRun,
          pipelineRunId: id.isolationRun,
          files: [
            {
              name: "missing.md",
              size: 1,
              hash: readFailureHash,
              mimetype: "text/markdown",
              needsCompile: true,
            },
            {
              name: "cleanup.md",
              size: staged.get(cleanupFailureHash)!.length,
              hash: cleanupFailureHash,
              mimetype: "text/markdown",
              needsCompile: true,
            },
          ],
        });
      }),
    );

    expect(result).toEqual({ ingested: 1, skipped: 0, failed: 1 });
    expect(logEvents).toContainEqual({
      event: "staged_file_ingest.fetch_failed",
      fields: expect.objectContaining({
        file_name: "missing.md",
        error_type: "ReadStorageDefect",
      }),
    });
    expect(logEvents).toContainEqual({
      event: "staged_file_ingest.cleanup_failures",
      fields: expect.objectContaining({ failed: 1, total: 2 }),
    });

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          documents: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(sourceDocuments).where(eq(sourceDocuments.vaultId, id.vault)),
            )
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) =>
              d
                .select()
                .from(compileIntents)
                .where(eq(compileIntents.pipelineRunId, id.isolationRun)),
            )
            .pipe(Effect.orDie),
          run: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.isolationRun)))
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(state.documents).toHaveLength(1);
    expect(state.intents).toHaveLength(1);
    expect(state.run[0]).toMatchObject({
      status: "running",
      phaseStatus: "completed",
      error: null,
      compileIntentId: state.intents[0]?.id,
    });
    expect(state.run[0]?.warnings).toEqual([
      expect.objectContaining({
        phase: "read_files",
        count: 1,
        items: [expect.stringContaining("missing.md")],
      }),
    ]);
  }, 30_000);

  it("logs and persists a descriptive staged terminal failure for a non-Error defect", async () => {
    const hash = stageBytes(Buffer.from("# Defective write\n\nThe failure must stay observable."));
    const sourceId = sourceIdForKey(id.vault, `upload:${hash}`);
    const path = `raw/docs/${sourceId}.md`;
    writeDefects.add(path);

    const result = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.stagedFailureRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
        return yield* Effect.exit(
          executeStaged({
            vaultId: id.vault,
            batchId: id.stagedFailureRun,
            pipelineRunId: id.stagedFailureRun,
            files: [
              {
                name: "defect.md",
                size: staged.get(hash)!.length,
                hash,
                mimetype: "text/markdown",
                needsCompile: true,
              },
            ],
          }),
        );
      }),
    );
    expect(result._tag).toBe("Failure");
    expect(logEvents).toContainEqual({
      event: "staged_file_ingest.failed",
      fields: expect.objectContaining({
        pipeline_run_id: id.stagedFailureRun,
        step: "persist",
        error_type: "S3WriteDefect",
        error_message: `write rejected for ${path}`,
      }),
    });

    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.stagedFailureRun)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(state[0]).toMatchObject({
      status: "failed",
      currentPhase: "source_ingest",
      phaseStatus: "failed",
      error: `S3WriteDefect: write rejected for ${path}`,
    });
    expect(state[0]?.error).not.toBe("undefined");
  }, 30_000);

  it("resume-after-persist preserves the journaled ingest decision and creates the intent", async () => {
    const hash = testFingerprint("f");
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.resumeRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    await run(
      acceptStaged({
        vaultId: id.vault,
        batchId: id.resumeRun,
        pipelineRunId: id.resumeRun,
        files: [
          { name: "resume.md", size: 1, hash, mimetype: "text/markdown", needsCompile: true },
        ],
      }),
    );
    const first = startResumeRunner("pause", id.resumeRun, hash);
    await waitForRunnerOutput(first, "STAGED persist journaled");
    const liveRecovered = await Effect.runPromise(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .update(pipelineRuns)
              .set({
                status: "running",
                activeTaskId: id.resumeRun,
                activeTaskType: "staged_file_ingest",
                updatedAt: new Date(0),
              })
              .where(eq(pipelineRuns.id, id.resumeRun)),
          )
          .pipe(Effect.orDie);
        return yield* settleRuns;
      }).pipe(Effect.provide(Layer.mergeAll(PipelineLive, EngineLive))),
    );
    expect(liveRecovered).not.toContain(id.resumeRun);
    first.kill("SIGKILL");
    await new Promise<void>((resolve) => first.once("exit", () => resolve()));

    const second = startResumeRunner("resume", id.resumeRun, hash);
    const resumed = await waitForRunnerExit(second);
    expect(resumed.code).toBe(0);
    expect(resumed.output).toContain('STAGED completed {"ingested":1,"skipped":0,"failed":0}');
    expect(resumed.output).not.toContain("persist activity replayed unexpectedly");

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          documents: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(sourceDocuments).where(eq(sourceDocuments.vaultId, id.vault)),
            )
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(compileIntents).where(eq(compileIntents.pipelineRunId, id.resumeRun)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(rows.documents).toHaveLength(1);
    expect(rows.intents).toHaveLength(1);
  }, 60_000);

  it("dispatches the compile workflow through the no-topics publish happy path", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({ id: id.compileIntent, vaultId: id.vault }),
          )
          .pipe(Effect.orDie);
        const reconciler = yield* CompileIntentReconciler;
        expect((yield* reconciler.reconcileOnce()).dispatched).toBe(1);
        expect((yield* reconcileUntilSatisfied(reconciler)).satisfied).toBe(1);
      }),
    );

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          intent: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(compileIntents).where(eq(compileIntents.id, id.compileIntent)),
            )
            .pipe(Effect.orDie),
          pipeline: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.compileIntent)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(rows.intent[0]?.satisfiedAt).not.toBeNull();
    expect(rows.pipeline[0]).toMatchObject({
      status: "completed",
      currentPhase: "publish",
      phaseStatus: "completed",
      error: null,
    });
    expect(rows.pipeline[0]?.stages.at(-1)?.steps).toEqual([
      {
        key: "finalize_compile",
        label: "Finalizing",
        status: "completed",
        done: null,
        total: null,
        detail: "",
      },
    ]);
  }, 30_000);

  it("preserves the last render progress snapshot when a later phase seam fails", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.renderFailureRun,
              vaultId: id.vault,
              trigger: "manual",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie);
      }),
    );

    const result = await Effect.runPromise(
      Effect.result(
        CompileWorkflow.execute({
          intentId: id.renderFailureIntent,
          vaultId: id.vault,
          pipelineRunId: id.renderFailureRun,
        }),
      ).pipe(Effect.provide(RenderFailureLive)),
    );
    expect(result).toMatchObject({
      _tag: "Failure",
      failure: {
        _tag: "CompilePhaseFailed",
        phase: "render",
        errorType: "Error",
        message: "forced render seam",
      },
    });

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.renderFailureRun)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(rows[0]).toMatchObject({
      status: "failed",
      currentPhase: "render",
      phaseStatus: "failed",
      error: "Error: forced render seam",
    });
    expect(logEvents).toContainEqual({
      event: "compile_workflow.phase_failed",
      fields: expect.objectContaining({
        pipeline_run_id: id.renderFailureRun,
        step: "render",
        error_type: "Error",
        error_message: "forced render seam",
      }),
    });
    expect(rows[0]?.stages.at(-1)?.steps).toEqual([
      {
        key: "write_articles",
        label: "Writing articles",
        status: "completed",
        done: 1,
        total: 1,
        detail: "",
      },
      {
        key: "link_articles",
        label: "Linking articles",
        status: "running",
        done: 0,
        total: 1,
        detail: "",
      },
      {
        key: "index_articles",
        label: "Indexing articles",
        status: "pending",
        done: null,
        total: null,
        detail: "",
      },
    ]);
  }, 30_000);

  it("leaves a run that is waiting on its queued compile intent alone", async () => {
    const recovered = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.queuedRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "pending",
              currentPhase: "source_ingest",
              phaseStatus: "completed",
              updatedAt: new Date(0),
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .insert(compileIntents)
              .values({ id: id.queuedIntent, vaultId: id.vault, pipelineRunId: id.queuedRun }),
          )
          .pipe(Effect.orDie);
        return yield* settleRuns;
      }),
    );
    expect(recovered).not.toContain(id.queuedRun);

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.queuedRun)))
          .pipe(Effect.orDie);
      }),
    );
    expect(rows[0]?.status).toBe("pending");
  });

  it("fails a run whose work record is gone with a clear lost message", async () => {
    const settled = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.zombieRun,
              vaultId: id.vault,
              trigger: "staged_files",
              status: "running",
              currentPhase: "source_ingest",
              phaseStatus: "started",
              activeTaskId: id.zombieRun,
              activeTaskType: "staged_file_ingest",
            }),
          )
          .pipe(Effect.orDie);
        return yield* settleRuns;
      }),
    );
    expect(settled).toContain(id.zombieRun);
    const rows = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.zombieRun)))
          .pipe(Effect.orDie),
      ),
    );
    expect(rows[0]).toMatchObject({ status: "failed", error: LOST_RUN_ERROR });
  });

  it("leaves a run whose compile waits behind another compile in its vault alone", async () => {
    const settled = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.queuedUrlRun,
              vaultId: id.vault,
              trigger: "url",
              status: "running",
              currentPhase: "source_ingest",
              phaseStatus: "completed",
              compileIntentId: id.queuedUrlIntent,
              activeTaskId: id.queuedUrlIntent,
              activeTaskType: "compile",
              updatedAt: new Date(0),
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({
              id: id.queuedUrlIntent,
              vaultId: id.vault,
              pipelineRunId: id.queuedUrlRun,
            }),
          )
          .pipe(Effect.orDie);
        return yield* settleRuns;
      }),
    );
    expect(settled).not.toContain(id.queuedUrlRun);
    const rows = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.queuedUrlRun)))
          .pipe(Effect.orDie),
      ),
    );
    expect(rows[0]?.status).toBe("running");
  });

  it("dispatches a compile again when its workflow left no record", async () => {
    const state = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.maskedCompileRun,
              vaultId: id.vault,
              trigger: "manual",
              status: "running",
              currentPhase: "ingest",
              phaseStatus: "progress",
              compileIntentId: id.maskedCompileIntent,
              activeTaskId: id.maskedCompileIntent,
              activeTaskType: "compile",
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({
              id: id.maskedCompileIntent,
              vaultId: id.vault,
              pipelineRunId: id.maskedCompileRun,
              dispatchedAt: new Date(0),
            }),
          )
          .pipe(Effect.orDie);
        const settled = yield* settleRuns;
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const [row] = yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.maskedCompileRun)),
            )
            .pipe(Effect.orDie);
          if (row?.status !== "running" && row?.status !== "pending") return { settled, row };
          yield* Effect.sleep("50 millis");
        }
        throw new Error("redispatched compile did not finish");
      }),
    );
    expect(state.settled).not.toContain(id.maskedCompileRun);
    expect(state.row).toMatchObject({ status: "completed", error: null });
  }, 30_000);

  it("fails a run whose compile workflow ended in failure without recording it", async () => {
    await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.deadCompileRun,
              vaultId: id.vault,
              trigger: "manual",
              status: "pending",
              currentPhase: "",
              phaseStatus: "",
            }),
          )
          .pipe(Effect.orDie),
      ),
    );
    await Effect.runPromise(
      Effect.result(
        CompileWorkflow.execute({
          intentId: id.deadCompileIntent,
          vaultId: id.vault,
          pipelineRunId: id.deadCompileRun,
        }),
      ).pipe(Effect.provide(RenderFailureLive)),
    );
    const settled = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d
              .update(pipelineRuns)
              .set({
                status: "running",
                phaseStatus: "progress",
                error: null,
                completedAt: null,
                activeTaskId: id.deadCompileIntent,
                activeTaskType: "compile",
              })
              .where(eq(pipelineRuns.id, id.deadCompileRun)),
          )
          .pipe(Effect.orDie);
        return yield* settleRuns;
      }),
    );
    expect(settled).toContain(id.deadCompileRun);
    const rows = await run(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.deadCompileRun)))
          .pipe(Effect.orDie),
      ),
    );
    expect(rows[0]).toMatchObject({ status: "failed" });
    expect(rows[0]?.error).toContain("forced render seam");
  }, 30_000);

  it("does not satisfy a terminal run without a compile workflow journal entry", async () => {
    const satisfied = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.terminalRun,
              vaultId: id.vault,
              trigger: "manual",
              status: "failed",
              currentPhase: "source_ingest",
              phaseStatus: "failed",
              completedAt: new Date(),
            }),
          )
          .pipe(Effect.orDie);
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(compileIntents).values({
              id: id.terminalIntent,
              vaultId: id.vault,
              pipelineRunId: id.terminalRun,
              dispatchedAt: new Date(),
            }),
          )
          .pipe(Effect.orDie);
        const reconciler = yield* CompileIntentReconciler;
        return (yield* reconciler.reconcileOnce()).satisfied;
      }),
    );
    expect(satisfied).toBe(0);
  });

  it("keeps compile workflow terminal states stable", async () => {
    await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(pipelineRuns).values({
              id: id.terminalRun,
              vaultId: id.vault,
              trigger: "manual",
              status: "cancelled",
              currentPhase: "source_ingest",
              phaseStatus: "cancelled",
              completedAt: new Date(),
            }),
          )
          .pipe(Effect.orDie);
        yield* CompileWorkflow.execute(
          {
            intentId: id.terminalIntent,
            vaultId: id.vault,
            pipelineRunId: id.terminalRun,
          },
          { discard: true },
        );
        yield* Effect.sleep("250 millis");
      }),
    );

    const rows = await run(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.terminalRun)))
          .pipe(Effect.orDie);
      }),
    );
    expect(rows[0]).toMatchObject({
      status: "cancelled",
      currentPhase: "source_ingest",
      phaseStatus: "cancelled",
    });
    // The phase-boundary guard interrupts before any phase runs, so the
    // workflow writes nothing for a cancelled run.
    expect(written.size).toBe(0);
  }, 30_000);
});
