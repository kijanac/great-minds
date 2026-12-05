import {
  compileIntents,
  pipelineRuns,
  sourceDocuments,
  urlIngestRequests,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../src/platform/markdown.ts";
import { admitSource } from "../src/sources/source-documents.ts";
import { sourceIdForKey } from "../src/sources/source-identity.ts";
import { mcpKey } from "./fixtures/web-session.ts";
import { UrlIngestService } from "../src/sources/url-ingest.ts";
import { openMcp } from "./fixtures/mcp.ts";
import {
  decodeUuid,
  id,
  currentState,
  currentFixture,
  runDb,
  readVaultFile,
  api,
  withLocalHttpServer,
  sourceIngested,
  waitForPipelineRun,
  asRecord,
  useWriteEndpoints,
} from "./fixtures/write-endpoints.ts";

describe("URL ingest writes", () => {
  useWriteEndpoints();

  it("accepts durable jobs/url with owner guard, stable identity, retry, and terminal failures", async () => {
    const { aliceToken, carolToken, malloryToken } = currentFixture();
    let releaseSlowResponse: (() => void) | undefined;
    let markSlowRequestStarted: (() => void) | undefined;
    const slowRequestStarted = new Promise<void>((resolve) => {
      markSlowRequestStarted = resolve;
    });
    await withLocalHttpServer(
      (request, response) => {
        if (request.url === "/slow") {
          response.writeHead(200, { "content-type": "text/plain" });
          releaseSlowResponse = () => response.end("Durably accepted slow URL body.");
          markSlowRequestStarted?.();
          return;
        }
        if (request.url === "/ok") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Local Article</title></head><body><main><h1>Local Article</h1><p>Converted paragraph.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/one/report") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Report Alpha</title></head><body><main><p>Alpha report body remains its own source.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/two/report?version=2") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end(
            "<html><head><title>Report Beta</title></head><body><main><p>Beta report body must coexist with alpha.</p></main></body></html>",
          );
          return;
        }
        if (request.url === "/reconcile") {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("Recovered URL operation body.");
          return;
        }
        if (request.url === "/pdf") {
          response.writeHead(200, { "content-type": "application/pdf" });
          response.end(Buffer.from("%PDF-1.7\nnot indexed\n"));
          return;
        }
        response.writeHead(500, { "content-type": "text/plain" });
        response.end("failed");
      },
      async (origin) => {
        const slowUrl = `${origin}/slow`;
        const acceptedSlow = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlSlowRun,
          url: slowUrl,
        });
        expect(acceptedSlow.status).toBe(201);
        expect(asRecord(acceptedSlow.body)).toMatchObject({
          id: id.m32UrlSlowRun,
          status: "pending",
        });
        await slowRequestStarted;
        const acceptedRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(urlIngestRequests)
                  .where(eq(urlIngestRequests.id, id.m32UrlSlowRun)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(acceptedRows[0]).toMatchObject({
          id: id.m32UrlSlowRun,
          createdBy: id.alice,
          canonicalUrl: slowUrl,
        });
        if (releaseSlowResponse === undefined) {
          throw new Error("slow URL request was not held");
        }
        releaseSlowResponse();
        await waitForPipelineRun(id.m32UrlSlowRun, sourceIngested);
        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db
              .vault(id.vault)
              .write((d) =>
                d
                  .update(compileIntents)
                  .set({ dispatchedAt: sql`now()`, satisfiedAt: sql`now()` })
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlSlowRun)),
              )
              .pipe(Effect.orDie);
          }),
        );

        const mcp = await openMcp(
          currentState().started.url,
          await mcpKey(currentState().started.url, aliceToken),
        );
        const ownerSuccess = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlRun,
          url: `${origin}/ok#ignored-fragment`,
        });
        expect(ownerSuccess.status).toBe(201);
        expect(asRecord(ownerSuccess.body)).toMatchObject({
          id: id.m32UrlRun,
          trigger: "url",
          status: "pending",
          current_phase: "source_ingest",
        });
        await waitForPipelineRun(id.m32UrlRun, sourceIngested);

        const mcpReplay = await mcp.call("ingest_url", {
          vault_id: id.vault,
          job_id: id.m32UrlRun,
          url: `${origin}/ok#another-fragment`,
        });
        expect(asRecord(mcpReplay.result).structuredContent).toMatchObject({ id: id.m32UrlRun });
        const canonicalUrl = `${origin}/ok`;
        const sourceId = sourceIdForKey(id.vault, `url:${canonicalUrl}`);
        expect(asRecord(ownerSuccess.body).source_id).toBe(sourceId);
        const ownerJob = await api("GET", `/vaults/${id.vault}/jobs/${id.m32UrlRun}`, aliceToken);
        expect(asRecord(ownerJob.body)).toMatchObject({ trigger: "url", source_id: sourceId });
        const sourcePath = `raw/docs/ok-${sourceId}.md`;
        const markdown = await readVaultFile(id.vault, sourcePath);
        const incarnationId = decodeUuid(parseFrontmatter(markdown).frontmatter.source_incarnation);
        expect(markdown).toBe(
          `---\nsource_id: ${sourceId}\ncanonical_url: ${canonicalUrl}\nsource_type: document\nurl: ${canonicalUrl}\norigin: ${new URL(origin).host}\nsource_incarnation: ${incarnationId}\n---\n# Local Article\n\nConverted paragraph. ^p0\n`,
        );

        const successRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            const sourceRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(sourceDocuments).where(eq(sourceDocuments.id, sourceId)),
              )
              .pipe(Effect.orDie);
            const intentRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(compileIntents)
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlRun)),
              )
              .pipe(Effect.orDie);
            const runRows = yield* db
              .vault(id.vault)
              .query((d) => d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlRun)))
              .pipe(Effect.orDie);
            const requestRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(urlIngestRequests).where(eq(urlIngestRequests.id, id.m32UrlRun)),
              )
              .pipe(Effect.orDie);
            return { sourceRows, intentRows, runRows, requestRows };
          }),
        );
        expect(successRows.sourceRows).toHaveLength(1);
        expect(successRows.sourceRows[0]).toMatchObject({
          id: sourceId,
          incarnationId,
          filePath: sourcePath,
          sourceType: "document",
          url: canonicalUrl,
          canonicalUrl,
        });
        expect(successRows.intentRows).toHaveLength(1);
        expect(successRows.runRows[0]?.compileIntentId).toBe(successRows.intentRows[0]?.id);
        expect(successRows.requestRows[0]).toMatchObject({
          id: id.m32UrlRun,
          sourceIncarnationId: incarnationId,
          createdBy: id.alice,
          canonicalUrl,
        });
        expect(successRows.requestRows[0]?.dispatchedAt).not.toBeNull();

        const viewerDenied = await api("POST", `/vaults/${id.vault}/jobs/url`, carolToken, {
          job_id: "00000000-0000-4000-8000-000000013198",
          url: canonicalUrl,
        });
        expect(viewerDenied.status).toBe(403);

        const alphaUrl = `${origin}/one/report`;
        const betaUrl = `${origin}/two/report?version=2`;
        const alphaId = sourceIdForKey(id.vault, `url:${alphaUrl}`);
        const betaId = sourceIdForKey(id.vault, `url:${betaUrl}`);
        const alphaPath = `raw/docs/report-${alphaId}.md`;
        const betaPath = `raw/docs/report-${betaId}.md`;
        const alpha = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlCollisionA,
          url: alphaUrl,
        });
        const beta = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlCollisionB,
          url: betaUrl,
        });
        expect([alpha.status, beta.status]).toEqual([201, 201]);
        await Promise.all([
          waitForPipelineRun(id.m32UrlCollisionA, sourceIngested),
          waitForPipelineRun(id.m32UrlCollisionB, sourceIngested),
        ]);
        expect(await readVaultFile(id.vault, alphaPath)).toContain(
          "Alpha report body remains its own source.",
        );
        expect(await readVaultFile(id.vault, betaPath)).toContain(
          "Beta report body must coexist with alpha.",
        );

        const replay = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlReplayRun,
          url: alphaUrl,
        });
        expect(replay.status).toBe(201);
        await waitForPipelineRun(id.m32UrlReplayRun, sourceIngested);
        const collisionRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) => d.select().from(sourceDocuments))
              .pipe(Effect.orDie);
          }),
        );
        expect(collisionRows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: alphaId, filePath: alphaPath, canonicalUrl: alphaUrl }),
            expect.objectContaining({ id: betaId, filePath: betaPath, canonicalUrl: betaUrl }),
          ]),
        );
        expect(collisionRows.filter((row) => row.id === alphaId)).toHaveLength(1);

        const failed = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlFailRun,
          url: `${origin}/fail`,
        });
        expect(failed.status).toBe(201);
        await waitForPipelineRun(id.m32UrlFailRun, (row) => row.status === "failed");
        const failedRuns = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            return yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlFailRun)),
              )
              .pipe(Effect.orDie);
          }),
        );
        expect(failedRuns).toHaveLength(1);
        expect(failedRuns[0]).toMatchObject({
          status: "failed",
          currentPhase: "source_ingest",
        });
        expect(failedRuns[0]?.error).toContain("Failed to fetch URL: HTTP 500");

        const pdfFailed = await api("POST", `/vaults/${id.vault}/jobs/url`, aliceToken, {
          job_id: id.m32UrlPdfRun,
          url: `${origin}/pdf`,
        });
        expect(pdfFailed.status).toBe(201);
        await waitForPipelineRun(id.m32UrlPdfRun, (row) => row.status === "failed");
        const pdfRows = await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            const runRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d.select().from(pipelineRuns).where(eq(pipelineRuns.id, id.m32UrlPdfRun)),
              )
              .pipe(Effect.orDie);
            const sourceRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(sourceDocuments)
                  .where(eq(sourceDocuments.canonicalUrl, `${origin}/pdf`)),
              )
              .pipe(Effect.orDie);
            const intentRows = yield* db
              .vault(id.vault)
              .query((d) =>
                d
                  .select()
                  .from(compileIntents)
                  .where(eq(compileIntents.pipelineRunId, id.m32UrlPdfRun)),
              )
              .pipe(Effect.orDie);
            return { runRows, sourceRows, intentRows };
          }),
        );
        expect(pdfRows.runRows).toHaveLength(1);
        expect(pdfRows.runRows[0]).toMatchObject({
          status: "failed",
          currentPhase: "source_ingest",
        });
        expect(pdfRows.runRows[0]?.error).toContain("Could not read PDF");
        expect(pdfRows.sourceRows).toHaveLength(0);
        expect(pdfRows.intentRows).toHaveLength(0);

        const retried = await api(
          "POST",
          `/vaults/${id.vault}/jobs/${id.m32UrlFailRun}/retry`,
          aliceToken,
          { job_id: id.m32UrlRetryRun },
        );
        expect(retried.status).toBe(201);
        expect(asRecord(retried.body)).toMatchObject({
          id: id.m32UrlRetryRun,
          trigger: "url",
          status: "pending",
        });
        const retriedRun = await waitForPipelineRun(
          id.m32UrlRetryRun,
          (row) => row.status === "failed",
        );
        expect(retriedRun.error).toContain("Failed to fetch URL: HTTP 500");
        const repeated = await mcp.call("retry_url_job", {
          vault_id: id.vault,
          job_id: id.m32UrlFailRun,
          next_job_id: id.m32UrlRetryRun,
        });
        expect(asRecord(repeated.result).structuredContent).toMatchObject({
          id: id.m32UrlRetryRun,
        });

        const reconciledUrl = `${origin}/reconcile`;
        await runDb(
          Effect.gen(function* () {
            const db = yield* testDb;
            yield* db
              .vault(id.vault)
              .write((d) =>
                d.insert(pipelineRuns).values({
                  id: id.m32UrlReconcileRun,
                  trigger: "url",
                  status: "pending",
                  currentPhase: "source_ingest",
                  activeTaskId: id.m32UrlReconcileRun,
                  activeTaskType: "url_ingest",
                }),
              )
              .pipe(Effect.orDie);
            yield* db.vault(id.vault).transaction((tx) =>
              Effect.gen(function* () {
                const sourceId = sourceIdForKey(id.vault, `url:${reconciledUrl}`);
                const source = yield* admitSource(
                  tx,
                  sourceId,
                  `raw/docs/reconcile-${sourceId}.md`,
                );
                yield* tx.insert(urlIngestRequests).values({
                  id: id.m32UrlReconcileRun,
                  createdBy: id.alice,
                  canonicalUrl: reconciledUrl,
                  sourceIncarnationId: source.incarnationId,
                });
              }),
            );
            const urlIngest = yield* UrlIngestService;
            expect(yield* urlIngest.reconcileOnce()).toBe(1);
          }),
        );
        await waitForPipelineRun(id.m32UrlReconcileRun, sourceIngested);
        const reconciledSourceId = sourceIdForKey(id.vault, `url:${reconciledUrl}`);
        expect(
          await readVaultFile(id.vault, `raw/docs/reconcile-${reconciledSourceId}.md`),
        ).toContain("Recovered URL operation body.");

        const denied = await api("POST", `/vaults/${id.vault}/jobs/url`, malloryToken, {
          job_id: "00000000-0000-4000-8000-000000013199",
          url: `${origin}/ok`,
        });
        expect(denied.status).toBe(403);
      },
    );
  });
});
