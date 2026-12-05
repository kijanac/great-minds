import { join } from "node:path";
import {
  compileIntents,
  fileIngestBatches,
  fileIngestFiles,
  pipelineRuns,
  sourceIncarnations,
  sourceDocuments,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { bodyContentHash, fileContentHash, rawFileHash } from "../src/platform/crypto.ts";
import { FileIngestBatches } from "../src/sources/file-ingest-batches.ts";
import { parseFrontmatter } from "../src/platform/markdown.ts";
import { sourceIdForKey } from "../src/sources/source-identity.ts";
import { mcpKey } from "./fixtures/web-session.ts";
import { seedSources } from "./fixtures/source-documents.ts";
import { openMcp } from "./fixtures/mcp.ts";
import {
  initialTime,
  decodeUuid,
  id,
  currentState,
  currentFixture,
  runDb,
  readVaultFile,
  fileExists,
  api,
  uploadApi,
  uploadEndlessBody,
  sourceIngested,
  asRecord,
  asArray,
  countTable,
  waitFor,
  useWriteEndpoints,
} from "./fixtures/write-endpoints.ts";

describe("file ingest writes", () => {
  useWriteEndpoints();

  it("ingests raw markdown with owner guards, frontmatter, hashes, and compile intents", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const input = {
      content: "# Raw Title\n\nRaw body paragraph.",
      dest: "raw/docs/raw-direct.md",
      origin: "fixture",
    };
    const raw = await api("POST", `/vaults/${id.vault}/ingest`, aliceToken, input);
    expect(raw.status).toBe(201);
    const rawResult = asRecord(raw.body);
    const rawId = decodeUuid(rawResult.id);
    const rawPath = String(rawResult.file_path);
    expect(rawPath).toBe(`raw/docs/raw-direct-${rawId}.md`);
    const rawText = await readVaultFile(id.vault, rawPath);
    const incarnationId = decodeUuid(parseFrontmatter(rawText).frontmatter.source_incarnation);
    expect(rawText).toBe(
      `---\nsource_id: ${rawId}\nsource_type: document\norigin: fixture\nsource_incarnation: ${incarnationId}\n---\n# Raw Title\n\nRaw body paragraph. ^p0\n`,
    );

    const rawRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) => d.select().from(sourceDocuments).where(eq(sourceDocuments.id, rawId)))
          .pipe(Effect.orDie);
      }),
    );
    expect(rawRows).toHaveLength(1);
    expect(rawRows[0]).toMatchObject({
      id: rawId,
      filePath: rawPath,
      sourceType: "document",
      origin: "fixture",
      incarnationId,
      fileHash: fileContentHash(rawText),
      bodyHash: bodyContentHash("# Raw Title\n\nRaw body paragraph. ^p0\n"),
      clientHash: null,
    });
    const readById = await api("GET", `/vaults/${id.vault}/raw/sources/${rawId}`, aliceToken);
    expect(readById.status).toBe(200);
    expect(asRecord(asRecord(readById.body).article)).toMatchObject({
      id: rawId,
      file_path: rawPath,
    });
    expect(asRecord(readById.body).body).toBe("# Raw Title\n\nRaw body paragraph. ^p0\n");
    expect(await countTable(compileIntents)).toBe(1);

    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const added = asRecord(
      asRecord((await mcp.call("ingest_text", { vault_id: id.vault, ...input })).result)
        .structuredContent,
    );
    const addedRead = await api("GET", `/vaults/${id.vault}/raw/sources/${added.id}`, aliceToken);
    expect(addedRead.status).toBe(200);
    expect(asRecord(addedRead.body).body).toBe(asRecord(readById.body).body);

    const editorDenied = await api("POST", `/vaults/${id.vault}/ingest`, bobToken, {
      content: "Denied",
      dest: "raw/docs/denied.md",
    });
    expect(editorDenied.status).toBe(403);
  });

  it("stages local files through the shared durable ingest workflow", async () => {
    const { aliceToken, carolToken } = currentFixture();
    const encoder = new TextEncoder();
    const inputs = [
      {
        name: "report.md",
        type: "text/markdown",
        bytes: encoder.encode("# Alpha report\n\nAlpha upload body."),
      },
      {
        name: "report.txt",
        type: "text/plain",
        bytes: encoder.encode("# Beta report\n\nBeta upload body."),
      },
      {
        name: "html-upload.html",
        type: "text/html",
        bytes: encoder.encode(
          "<html><head><title>HTML Upload</title></head><body><main><h1>HTML Upload</h1><p>Converted upload paragraph.</p></main></body></html>",
        ),
      },
    ].map((input) => ({ ...input, hash: rawFileHash(input.bytes) }));
    const manifest = inputs.map((input) => ({
      name: input.name,
      size: input.bytes.byteLength,
      hash: input.hash,
      mimetype: input.type,
    }));

    const viewerPrepare = await api("POST", `/vaults/${id.vault}/file-ingests`, carolToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(viewerPrepare.status).toBe(403);

    const duplicateManifest = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [manifest[0], manifest[0]],
    });
    expect(duplicateManifest.status).toBe(400);
    expect(duplicateManifest.body).toMatchObject({
      detail: "duplicate file hashes are not allowed",
    });

    const prepared = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(prepared.status).toBe(201);
    expect(asRecord(prepared.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      created_by: id.alice,
      status: "uploading",
    });
    expect(asArray(asRecord(prepared.body).targets)).toEqual(
      manifest.map((file) => ({ hash: file.hash, transport: "api" })),
    );
    expect(asArray(asRecord(prepared.body).files).map((file) => asRecord(file).source_id)).toEqual(
      manifest.map((file) => sourceIdForKey(id.vault, `upload:${file.hash}`)),
    );

    const invalidHashForm = new FormData();
    invalidHashForm.append("file", new Blob(["invalid"]), "invalid.md");
    const invalidHash = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/not-a-hash`,
      aliceToken,
      invalidHashForm,
    );
    expect(invalidHash.status).toBe(422);

    const mismatchForm = new FormData();
    mismatchForm.append("file", new Blob(["wrong bytes"]), inputs[0]!.name);
    const mismatch = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${inputs[0]!.hash}`,
      aliceToken,
      mismatchForm,
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.body).toMatchObject({
      detail: "Uploaded file does not match its manifest",
    });

    for (const input of inputs) {
      const form = new FormData();
      form.append("file", new Blob([input.bytes], { type: input.type }), input.name);
      const uploaded = await uploadApi(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${input.hash}`,
        aliceToken,
        form,
      );
      expect(uploaded.status).toBe(204);
      expect(
        await fileExists(
          join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, input.hash),
        ),
      ).toBe(true);
    }

    const processed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/commit`,
      aliceToken,
    );
    expect(processed.status).toBe(200);
    expect(asRecord(processed.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      trigger: "staged_files",
      source_id: null,
    });

    const completed = await waitFor(
      () =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return (yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)),
              )
              .pipe(Effect.orDie))[0];
          }),
        ),
      (run) => (run !== undefined && sourceIngested(run)) || run?.status === "failed",
    );
    expect(completed).toMatchObject({
      currentPhase: "source_ingest",
      status: "running",
    });

    const sourceIds = inputs.map((input) => sourceIdForKey(id.vault, `upload:${input.hash}`));
    expect(new Set(sourceIds).size).toBe(3);
    const sourcePaths = sourceIds.map((sourceId) => `raw/docs/${sourceId}.md`);
    expect(await readVaultFile(id.vault, sourcePaths[0]!)).toContain("Alpha upload body. ^p0");
    expect(await readVaultFile(id.vault, sourcePaths[1]!)).toContain("Beta upload body. ^p0");
    expect(await readVaultFile(id.vault, sourcePaths[2]!)).toContain(
      "# HTML Upload\n\nConverted upload paragraph. ^p0",
    );

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          sources: yield* db
            .vault(id.vault)
            .query((d) =>
              d
                .select({ id: sourceDocuments.id, clientHash: sourceDocuments.clientHash })
                .from(sourceDocuments),
            )
            .pipe(Effect.orDie),
          intents: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(compileIntents))
            .pipe(Effect.orDie),
          batches: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
          batchFiles: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(new Set(rows.sources.map((row) => row.id))).toEqual(new Set(sourceIds));
    expect(new Set(rows.sources.map((row) => row.clientHash))).toEqual(
      new Set(inputs.map((input) => input.hash)),
    );
    expect(rows.intents).toHaveLength(1);
    expect(rows.intents[0]?.pipelineRunId).toBe(id.m32StagedRun);
    expect(rows.batches).toHaveLength(1);
    expect(rows.batches[0]).toMatchObject({
      id: id.m32StagedRun,
      createdBy: id.alice,
      status: "completed",
    });
    expect(rows.batchFiles).toHaveLength(inputs.length);
    expect(new Set(rows.batchFiles.map((file) => file.status))).toEqual(new Set(["completed"]));
    const finished = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      aliceToken,
    );
    expect(asArray(asRecord(finished.body).files).map((file) => asRecord(file).source_id)).toEqual(
      sourceIds,
    );
    const opened = await api("GET", `/vaults/${id.vault}/raw/sources/${sourceIds[0]}`, aliceToken);
    expect(opened.status).toBe(200);
    expect(asRecord(opened.body).body).toContain("Alpha upload body.");

    for (const input of inputs) {
      expect(
        await fileExists(
          join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, input.hash),
        ),
      ).toBe(false);
    }

    const dupes = await api("POST", `/vaults/${id.vault}/file-ingests/check-dupes`, aliceToken, {
      client_hashes: inputs.map((input) => input.hash),
    });
    expect(dupes.status).toBe(200);
    expect(new Set(asRecord(dupes.body).existing as string[])).toEqual(
      new Set(inputs.map((input) => input.hash)),
    );
  });

  it("resumes durable receipts and isolates concurrent batch cleanup", async () => {
    const { aliceToken } = currentFixture();
    const bytes = new TextEncoder().encode("# Shared bytes\n\nEach batch owns its staging object.");
    const hash = rawFileHash(bytes);
    const manifest = [
      {
        name: "shared.md",
        size: bytes.byteLength,
        hash,
        mimetype: "text/markdown",
      },
    ];

    for (const batchId of [id.m32StagedRun, id.m32StagedRunOther]) {
      const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
        batch_id: batchId,
        files: manifest,
      });
      expect(created.status).toBe(201);
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: "text/markdown" }), "shared.md");
      const uploaded = await uploadApi(
        `/vaults/${id.vault}/file-ingests/${batchId}/files/${hash}`,
        aliceToken,
        form,
      );
      expect(uploaded.status).toBe(204);
    }

    const resumed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      aliceToken,
    );
    expect(resumed.status).toBe(200);
    expect(asArray(asRecord(resumed.body).files)[0]).toMatchObject({
      name: "shared.md",
      status: "uploaded",
    });
    expect(asRecord(resumed.body).targets).toEqual([]);

    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const cancelled = await mcp.call("cancel_job", { vault_id: id.vault, job_id: id.m32StagedRun });
    expect(asRecord(cancelled.result).structuredContent).toEqual({ job_id: id.m32StagedRun });
    expect(
      await fileExists(
        join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, hash),
      ),
    ).toBe(false);
    expect(
      await fileExists(
        join(currentState().storageRoot, "staging", id.vault, id.m32StagedRunOther, hash),
      ),
    ).toBe(true);

    const cancelledBatch = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      aliceToken,
    );
    expect(asRecord(cancelledBatch.body).status).toBe("cancelled");

    const committed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRunOther}/commit`,
      aliceToken,
    );
    expect(committed.status).toBe(200);
    const completed = await waitFor(
      () =>
        runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return (yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(fileIngestBatches)
                  .where(eq(fileIngestBatches.id, id.m32StagedRunOther)),
              )
              .pipe(Effect.orDie))[0];
          }),
        ),
      (batch) => batch?.status === "completed" || batch?.status === "failed",
    );
    expect(completed?.status).toBe("completed");
  });

  it("rejects raw uploads before reading the body unless the caller owns the declared target", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const bytes = new TextEncoder().encode("# Bounded\n\nThe manifest bounds this upload.");
    const hash = rawFileHash(bytes);
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [{ name: "bounded.md", size: bytes.byteLength, hash, mimetype: "text/markdown" }],
    });
    expect(created.status).toBe(201);

    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRunOther}/files/${hash}`,
        aliceToken,
      ),
    ).toBe(404);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
        bobToken,
      ),
    ).toBe(403);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${"d".repeat(64)}`,
        aliceToken,
      ),
    ).toBe(404);
    expect(
      await uploadEndlessBody(
        `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
        aliceToken,
      ),
    ).toBe(400);

    const stagedPath = join(currentState().storageRoot, "staging", id.vault, id.m32StagedRun, hash);
    expect(await fileExists(stagedPath)).toBe(false);
    const resumed = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      aliceToken,
    );
    expect(resumed.status).toBe(200);
    expect(asArray(asRecord(resumed.body).files)[0]).toMatchObject({ status: "pending" });

    const form = new FormData();
    form.append("file", new Blob([bytes], { type: "text/markdown" }), "bounded.md");
    const uploaded = await uploadApi(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
      aliceToken,
      form,
    );
    expect(uploaded.status).toBe(204);
    expect(await fileExists(stagedPath)).toBe(true);
    const replayed = await uploadEndlessBody(
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/files/${hash}`,
      aliceToken,
    );
    expect(replayed).toBe(204);
  });

  it("persists immutable file-ingest manifests before upload", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .transaction((tx) =>
            seedSources(tx, [
              {
                id: id.m32SourceA,
                filePath: "raw/docs/a.md",
                fileHash: "file-a",
                bodyHash: "body-a",
                clientHash: hashA,
                sourceType: "document",
                tags: [],
                derivedExtras: {},
              },
              {
                id: id.m32SourceB,
                filePath: "raw/docs/b.md",
                fileHash: "file-b",
                bodyHash: "body-b",
                clientHash: hashA,
                sourceType: "document",
                tags: [],
                derivedExtras: {},
              },
            ]),
          )
          .pipe(Effect.orDie);
      }),
    );

    const dupes = await api("POST", `/vaults/${id.vault}/file-ingests/check-dupes`, aliceToken, {
      client_hashes: [hashA, hashB],
    });
    expect(dupes.status).toBe(200);
    expect(asRecord(dupes.body).existing).toEqual([hashA, hashA]);

    const editorDupes = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/check-dupes`,
      bobToken,
      { client_hashes: [hashA] },
    );
    expect(editorDupes.status).toBe(403);

    const knownDuplicate = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRunOther,
      files: [{ name: "known.md", size: 10, hash: hashA, mimetype: "text/markdown" }],
    });
    expect(knownDuplicate.status).toBe(201);
    const knownFile = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return (yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select()
              .from(fileIngestFiles)
              .where(eq(fileIngestFiles.batchId, id.m32StagedRunOther)),
          )
          .pipe(Effect.orDie))[0];
      }),
    );
    expect(knownFile?.needsCompile).toBe(false);
    await api("POST", `/vaults/${id.vault}/compile/${id.m32StagedRunOther}/cancel`, aliceToken);

    const emptyCreate = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [],
    });
    expect(emptyCreate.status).toBe(400);
    expect(emptyCreate.body).toMatchObject({ detail: "no files provided" });

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) => d.delete(sourceDocuments))
          .pipe(Effect.orDie);
      }),
    );
    const manifest = [{ name: "a.md", size: 10, hash: hashA, mimetype: "text/markdown" }];
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(created.status).toBe(201);
    expect(asRecord(created.body)).toMatchObject({
      id: id.m32StagedRun,
      vault_id: id.vault,
      created_by: id.alice,
      status: "uploading",
    });

    const replayed = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: manifest,
    });
    expect(replayed.status).toBe(201);
    expect(asRecord(replayed.body).id).toBe(id.m32StagedRun);

    const conflicting = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [{ ...manifest[0], name: "different.md" }],
    });
    expect(conflicting.status).toBe(409);
    expect(conflicting.body).toMatchObject({
      detail: "Batch ID is bound to a different manifest",
    });

    const visibleToMember = await api(
      "GET",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}`,
      bobToken,
    );
    expect(visibleToMember.status).toBe(200);
    expect(asRecord(visibleToMember.body).targets).toEqual([]);
    const editorResume = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/resume`,
      bobToken,
    );
    expect(editorResume.status).toBe(403);

    const prematureCommit = await api(
      "POST",
      `/vaults/${id.vault}/file-ingests/${id.m32StagedRun}/commit`,
      aliceToken,
    );
    expect(prematureCommit.status).toBe(400);
    expect(prematureCommit.body).toMatchObject({ detail: "Waiting for uploads: a.md" });

    const rows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          runs: yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)))
            .pipe(Effect.orDie),
          batches: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
          files: yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie),
        };
      }),
    );
    expect(rows.runs[0]).toMatchObject({
      status: "running",
      currentPhase: "source_ingest",
      activeTaskId: null,
    });
    expect(rows.batches[0]).toMatchObject({
      createdBy: id.alice,
      status: "uploading",
    });
    expect(rows.files).toHaveLength(1);
    expect(rows.files[0]).toMatchObject({
      status: "pending",
      position: 0,
      needsCompile: true,
    });
    expect(await countTable(compileIntents)).toBe(0);
  });

  it("expires abandoned durable file-ingest batches", async () => {
    const { aliceToken } = currentFixture();
    const hash = "c".repeat(64);
    const created = await api("POST", `/vaults/${id.vault}/file-ingests`, aliceToken, {
      batch_id: id.m32StagedRun,
      files: [
        {
          name: "abandoned.md",
          size: 12,
          hash,
          mimetype: "text/markdown",
        },
      ],
    });
    expect(created.status).toBe(201);

    currentState().clock.set(new Date(initialTime.getTime() + 25 * 60 * 60 * 1000));
    const reconciled = await runDb(
      Effect.gen(function* () {
        const batches = yield* FileIngestBatches;
        return yield* batches.reconcileOnce();
      }),
    );
    expect(reconciled.expired).toBe(1);

    const state = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return {
          batch: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestBatches).where(eq(fileIngestBatches.id, id.m32StagedRun)),
            )
            .pipe(Effect.orDie))[0],
          file: (yield* db
            .vault(id.vault)
            .query((d) =>
              d.select().from(fileIngestFiles).where(eq(fileIngestFiles.batchId, id.m32StagedRun)),
            )
            .pipe(Effect.orDie))[0],
          run: (yield* db
            .vault(id.vault)
            .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32StagedRun)))
            .pipe(Effect.orDie))[0],
        };
      }),
    );
    expect(state.batch).toMatchObject({
      status: "failed",
      error: "Upload expired before all files arrived",
    });
    expect(state.file).toMatchObject({ status: "failed" });
    expect(state.run).toMatchObject({ status: "failed" });
    const admissions = await runDb(
      Effect.flatMap(testDb, (db) =>
        db
          .vault(id.vault)
          .query((d) => d.select().from(sourceIncarnations))
          .pipe(Effect.orDie),
      ),
    );
    expect(
      admissions.find((admission) => admission.id === state.file?.sourceIncarnationId),
    ).toMatchObject({ deletedAt: expect.any(Date), completedAt: expect.any(Date) });
  });
});
