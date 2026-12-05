import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  compileIntents,
  ideas,
  searchIndex,
  sourceIncarnations,
  sourceDocuments,
  sourceProposals,
  topicMembership,
} from "@great-minds/database";
import { testDb } from "./fixtures/test-db.ts";
import { eq, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../src/platform/markdown.ts";
import { SourceDocumentsService } from "../src/sources/source-documents.ts";
import { sourceIdForKey } from "../src/sources/source-identity.ts";
import { encodeSourceControl } from "../src/platform/storage/source-control.ts";
import { mcpKey } from "./fixtures/web-session.ts";
import { openMcp } from "./fixtures/mcp.ts";
import {
  initialTime,
  decodeUuid,
  id,
  currentState,
  currentFixture,
  runDb,
  EX_PROMOTE,
  EX_PROPOSAL,
  EX_EMPTY,
  EX_MISSING,
  EX_ANY,
  createSessionForTest,
  resetDatabase,
  resetStorage,
  writeVaultFile,
  readVaultFile,
  vaultFileExists,
  proposalFileExists,
  proposalRow,
  acceptDecisionWithoutFinishing,
  reconcileReviews,
  deletedLifetimes,
  seedSourceGraph,
  api,
  asRecord,
  countTable,
  useWriteEndpoints,
  reSeedBase,
} from "./fixtures/write-endpoints.ts";

describe("proposal and source deletion writes", () => {
  useWriteEndpoints();

  it("creates, lists, gets, approves, rejects, and guards source proposals", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();
    const viewerCreate = await api("POST", `/vaults/${id.vault}/proposals`, carolToken, {
      content: "viewer proposal",
      content_type: "texts",
    });
    expect(viewerCreate.status).toBe(403);

    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "A proposed source body.",
      content_type: "texts",
      title: "Proposed Source",
      author: "Editor",
    });
    expect(created.status).toBe(201);
    const proposal = asRecord(created.body);
    const proposalId = String(proposal.id);
    expect(proposal).toMatchObject({
      vault_id: id.vault,
      status: "pending",
      application: null,
      source_deleted: false,
      title: "Proposed Source",
      author: "Editor",
      content_type: "texts",
    });
    expect(await proposalFileExists(proposalId)).toBe(true);

    const listed = await api("GET", `/vaults/${id.vault}/proposals?status=pending`, carolToken);
    expect(listed.status).toBe(200);
    expect(asRecord(listed.body).pagination).toMatchObject({ total: 1 });

    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${proposalId}`, carolToken);
    expect(fetched.status).toBe(200);
    expect(asRecord(fetched.body).id).toBe(proposalId);

    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    expect(
      asRecord(
        (await ownerMcp.call("list_proposals", { vault_id: id.vault, status: "pending" })).result,
      ).structuredContent,
    ).toEqual(listed.body);
    expect(
      asRecord(
        (await ownerMcp.call("read_proposal", { vault_id: id.vault, proposal_id: proposalId }))
          .result,
      ).structuredContent,
    ).toEqual(fetched.body);
    const editorReview = await editorMcp.call("review_proposal", {
      vault_id: id.vault,
      proposal_id: proposalId,
      status: "approved",
    });
    expect(asRecord(editorReview.result).isError).toBe(true);

    const approved = await api("PATCH", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken, {
      status: "approved",
    });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: "approved", application: "applied" });
    const destPath = String(asRecord(approved.body).dest_path);
    expect(await vaultFileExists(id.vault, destPath)).toBe(true);
    expect(await proposalFileExists(proposalId)).toBe(true);
    expect(await countTable(compileIntents)).toBe(1);
    expect(await countTable(sourceDocuments)).toBe(1);

    const secondCreate = await editorMcp.call("create_proposal", {
      vault_id: id.vault,
      content: "A second proposed source body.",
      content_type: "texts",
      title: "Second Proposed Source",
    });
    const secondProposalId = String(asRecord(asRecord(secondCreate.result).structuredContent).id);
    const secondApproved = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${secondProposalId}`,
      aliceToken,
      { status: "approved" },
    );
    expect(secondApproved.status).toBe(200);
    const pendingIntents = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d
              .select({
                id: compileIntents.id,
                pipelineRunId: compileIntents.pipelineRunId,
                dispatchedAt: compileIntents.dispatchedAt,
              })
              .from(compileIntents)
              .where(isNull(compileIntents.dispatchedAt)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(pendingIntents).toHaveLength(1);
    expect(pendingIntents[0]?.pipelineRunId).toBeNull();

    const reviewedAgain = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${proposalId}`,
      aliceToken,
      { status: "rejected" },
    );
    expect(reviewedAgain.status).toBe(409);
    expect(reviewedAgain.body).toMatchObject({ detail: "Proposal already approved" });
    const retriedApproval = await ownerMcp.call("review_proposal", {
      vault_id: id.vault,
      proposal_id: proposalId,
      status: "approved",
    });
    expect(asRecord(retriedApproval.result).structuredContent).toMatchObject({
      status: "approved",
      application: "applied",
    });
    expect(await countTable(sourceDocuments)).toBe(2);

    const rejectCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Reject me.",
      content_type: "texts",
    });
    const rejectId = String(asRecord(rejectCreate.body).id);
    const rejected = await api("PATCH", `/vaults/${id.vault}/proposals/${rejectId}`, aliceToken, {
      status: "rejected",
    });
    expect(rejected.status).toBe(200);
    expect(await proposalFileExists(rejectId)).toBe(false);
  });

  it("accepts exactly one of two concurrent review decisions", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Contested proposal body.",
      content_type: "texts",
      title: "Contested Proposal",
    });
    expect(created.status).toBe(201);
    const proposalId = decodeUuid(String(asRecord(created.body).id));
    const proposalPath = `/vaults/${id.vault}/proposals/${proposalId}`;

    const reviews = await Promise.all([
      api("PATCH", proposalPath, aliceToken, { status: "approved" }),
      api("PATCH", proposalPath, aliceToken, { status: "rejected" }),
    ]);
    expect(reviews.map((review) => review.status).sort()).toEqual([200, 409]);
    const decision = asRecord(reviews.find((review) => review.status === 200)?.body).status;

    const row = await proposalRow(proposalId);
    expect(row.status).toBe(decision === "approved" ? "APPROVED" : "REJECTED");
    expect(row.reviewedAt).not.toBeNull();
    expect(row.completedAt).not.toBeNull();
    if (decision === "rejected") {
      expect(await proposalFileExists(proposalId)).toBe(false);
      expect(await countTable(sourceDocuments)).toBe(0);
      return;
    }
    expect(await readVaultFile(id.vault, row.destPath)).toContain("Contested proposal body.");
    expect(await proposalFileExists(proposalId)).toBe(true);
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
  });

  it("finishes accepted decisions whose requests died before completing them", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const approvedCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Orphaned approval body.",
      content_type: "texts",
    });
    const rejectedCreate = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Orphaned rejection body.",
      content_type: "texts",
    });
    const approvedId = decodeUuid(String(asRecord(approvedCreate.body).id));
    const rejectedId = decodeUuid(String(asRecord(rejectedCreate.body).id));
    await acceptDecisionWithoutFinishing(approvedId, "APPROVED");
    await acceptDecisionWithoutFinishing(rejectedId, "REJECTED");

    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken);
    expect(fetched.body).toMatchObject({ status: "approved", application: "applying" });
    const flip = await api("PATCH", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken, {
      status: "rejected",
    });
    expect(flip.status).toBe(409);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await proposalFileExists(rejectedId)).toBe(true);

    expect(await reconcileReviews()).toBe(2);
    const approvedRow = await proposalRow(approvedId);
    expect(approvedRow.status).toBe("APPROVED");
    expect(approvedRow.completedAt).not.toBeNull();
    expect(await readVaultFile(id.vault, approvedRow.destPath)).toContain(
      "Orphaned approval body.",
    );
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
    expect(await proposalFileExists(approvedId)).toBe(true);
    const rejectedRow = await proposalRow(rejectedId);
    expect(rejectedRow.status).toBe("REJECTED");
    expect(rejectedRow.completedAt).not.toBeNull();
    expect(await proposalFileExists(rejectedId)).toBe(false);
    expect(await reconcileReviews()).toBe(0);

    const repeat = await api("PATCH", `/vaults/${id.vault}/proposals/${approvedId}`, aliceToken, {
      status: "approved",
    });
    expect(repeat.status).toBe(200);
    expect(repeat.body).toMatchObject({ status: "approved", application: "applied" });
    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);
  });

  it("completes an accepted approval without publishing once its source lifetime has ended", async () => {
    const { aliceToken, bobToken } = currentFixture();
    const created = await api("POST", `/vaults/${id.vault}/proposals`, bobToken, {
      content: "Retired lifetime body.",
      content_type: "texts",
    });
    const proposalId = decodeUuid(String(asRecord(created.body).id));
    await acceptDecisionWithoutFinishing(proposalId, "APPROVED");
    const accepted = await proposalRow(proposalId);
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db.vault(id.vault).write((d) =>
          d
            .update(sourceIncarnations)
            .set({ deletedAt: sql`now()` })
            .where(eq(sourceIncarnations.id, accepted.sourceIncarnationId!)),
        );
      }),
    );

    expect(await reconcileReviews()).toBe(1);
    const row = await proposalRow(proposalId);
    expect(row.status).toBe("APPROVED");
    expect(row.completedAt).not.toBeNull();
    expect(row.outcome).toBe("SOURCE_ENDED");
    expect(await vaultFileExists(id.vault, row.destPath)).toBe(false);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    const fetched = await api("GET", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken);
    expect(fetched.body).toMatchObject({
      status: "approved",
      application: "not_applied",
      source_deleted: true,
    });
  });

  it("offers only rejection for a pending proposal whose source was deleted after submission", async () => {
    const { aliceToken, bobToken } = currentFixture();
    await seedSourceGraph();
    const request = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(request.status).toBe(201);
    const proposalId = String(asRecord(request.body).id);
    const deleted = await api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, aliceToken);
    expect(deleted.status).toBe(204);

    const listed = await api("GET", `/vaults/${id.vault}/proposals?status=pending`, aliceToken);
    expect(listed.body).toMatchObject({
      items: [{ id: proposalId, status: "pending", source_deleted: true }],
    });
    const approval = await api("PATCH", `/vaults/${id.vault}/proposals/${proposalId}`, aliceToken, {
      status: "approved",
    });
    expect(approval.status).toBe(409);
    expect(approval.body).toMatchObject({
      detail:
        "The source this proposal targets was deleted after it was submitted, so it can only be rejected.",
    });
    const rejection = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${proposalId}`,
      aliceToken,
      {
        status: "rejected",
      },
    );
    expect(rejection.status).toBe(200);
    expect(rejection.body).toMatchObject({ status: "rejected", application: null });
  });

  it("deletes sources directly and through idempotent editor deletion requests", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();
    await seedSourceGraph();

    const viewerRequest = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      carolToken,
    );
    expect(viewerRequest.status).toBe(403);
    expect(viewerRequest.body).toMatchObject({ detail: "Viewers cannot request source deletion" });

    const ownerRequest = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      aliceToken,
    );
    expect(ownerRequest.status).toBe(400);

    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.insert(sourceProposals).values({
              id: id.conflictingProposal,
              sourceIncarnationId: sql`(SELECT incarnation_id FROM source_documents WHERE id = ${id.source})`,
              userId: id.bob,
              status: "PENDING",
              contentType: "user_suggestion",
              title: "Conflicting proposal",
              destPath: "raw/books/capital.md",
              sourceId: id.source,
            }),
          )
          .pipe(Effect.orDie);
      }),
    );
    const conflict = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(conflict.status).toBe(409);
    expect(conflict.body).toMatchObject({
      detail: "A pending proposal already targets this source",
    });
    await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        yield* db
          .vault(id.vault)
          .write((d) =>
            d.delete(sourceProposals).where(eq(sourceProposals.id, id.conflictingProposal)),
          )
          .pipe(Effect.orDie);
      }),
    );

    const request = await api(
      "POST",
      `/vaults/${id.vault}/raw/sources/${id.source}/deletion-request`,
      bobToken,
    );
    expect(request.status).toBe(201);
    const deletionProposalId = String(asRecord(request.body).id);
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const duplicate = await editorMcp.call("request_source_deletion", {
      vault_id: id.vault,
      source_id: id.source,
    });
    expect(asRecord(asRecord(duplicate.result).structuredContent).id).toBe(deletionProposalId);

    const approved = await api(
      "PATCH",
      `/vaults/${id.vault}/proposals/${deletionProposalId}`,
      aliceToken,
      { status: "approved" },
    );
    expect(approved.status).toBe(200);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).not.toContain("Capital body.");
    expect(await proposalFileExists(deletionProposalId)).toBe(false);
    expect(await countTable(compileIntents)).toBe(0);
    expect(await deletedLifetimes()).toHaveLength(1);

    await resetDatabase();
    await resetStorage();
    await reSeedBase();
    const { aliceToken: freshAliceToken } = currentFixture();
    await seedSourceGraph();
    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, freshAliceToken),
    );
    const read = await api("GET", `/vaults/${id.vault}/raw/sources/${id.source}`, freshAliceToken);
    expect(read.status).toBe(200);
    expect(
      asRecord(
        (await ownerMcp.call("read_source", { vault_id: id.vault, source_id: id.source })).result,
      ).structuredContent,
    ).toEqual(read.body);
    const deleted = await ownerMcp.call("delete_source", {
      vault_id: id.vault,
      source_id: id.source,
    });
    expect(asRecord(deleted.result).structuredContent).toEqual({ source_id: id.source });
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);
    const deletionRows = await deletedLifetimes();
    expect(deletionRows).toHaveLength(1);
    expect(deletionRows[0]).toMatchObject({ attemptCount: 1 });
    expect(deletionRows[0]?.completedAt).toBeInstanceOf(Date);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).toBe(
      encodeSourceControl({
        sourceId: id.source,
        incarnationId: deletionRows[0]!.id,
        state: "deleted",
      }),
    );

    const missing = await api(
      "DELETE",
      `/vaults/${id.vault}/raw/sources/${id.source}`,
      freshAliceToken,
    );
    expect(missing.status).toBe(404);
  });

  it("commits source deletion and retries idempotent storage cleanup from its outbox", async () => {
    const { aliceToken } = currentFixture();
    await seedSourceGraph();
    const sourcePath = join(currentState().storageRoot, "vaults", id.vault, "raw/books/capital.md");
    await rm(sourcePath);
    await mkdir(sourcePath);

    const deleted = await api("DELETE", `/vaults/${id.vault}/raw/sources/${id.source}`, aliceToken);
    expect(deleted.status).toBe(204);
    expect(await countTable(sourceDocuments)).toBe(0);
    expect(await countTable(ideas)).toBe(0);
    expect(await countTable(topicMembership)).toBe(0);
    expect(await countTable(searchIndex)).toBe(0);
    expect(await countTable(compileIntents)).toBe(0);

    const pending = await deletedLifetimes();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ attemptCount: 1, completedAt: null });

    await rm(sourcePath, { recursive: true });
    const reconciled = await runDb(
      Effect.gen(function* () {
        const sourceDocumentsService = yield* SourceDocumentsService;
        return yield* sourceDocumentsService.reconcileDeletionsOnce();
      }),
    );
    expect(reconciled).toBe(1);

    const completed = await deletedLifetimes();
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ attemptCount: 2 });
    expect(completed[0]?.completedAt).toBeInstanceOf(Date);
    expect(await readVaultFile(id.vault, "raw/books/capital.md")).toBe(
      encodeSourceControl({
        sourceId: id.source,
        incarnationId: completed[0]!.id,
        state: "deleted",
      }),
    );
  });

  it("quotes the passage in user suggestions between owner direct ingest and editor proposals", async () => {
    const { aliceToken, bobToken, carolToken } = currentFixture();

    const owner = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, aliceToken, {
      body: "Owner suggestion.",
      anchored_to: "Owner Anchor",
      anchored_section: "The passage the owner selected.",
    });
    expect(owner.status).toBe(201);
    expect(asRecord(owner.body).mode).toBe("ingested");
    const ownerText = await readVaultFile(id.vault, String(asRecord(owner.body).file_path));
    expect(ownerText).toContain("source_type: user");
    expect(ownerText).toContain("origin: user-suggestion");
    expect(ownerText).toContain("anchored_to: Owner Anchor");
    expect(ownerText).toContain("> The passage the owner selected.");
    expect(ownerText).toContain("Owner suggestion.");
    expect(ownerText).not.toContain("intent:");

    currentState().clock.set(new Date(initialTime.getTime() + 1000));
    const mcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const editor = await mcp.call("submit_suggestion", {
      vault_id: id.vault,
      body: "Editor suggestion.",
      anchored_to: "Editor Anchor",
      anchored_section: "The passage the editor selected.",
    });
    const editorResult = asRecord(asRecord(editor.result).structuredContent);
    expect(editorResult.mode).toBe("proposed");
    const editorPath = String(editorResult.file_path);
    const proposalRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d.select().from(sourceProposals).where(eq(sourceProposals.destPath, editorPath)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(proposalRows).toHaveLength(1);
    expect(proposalRows[0]).toMatchObject({
      status: "PENDING",
      contentType: "user_suggestion",
      sourceId: String(editorResult.id),
    });
    const staged = await readFile(
      join(currentState().storageRoot, "proposals", `${proposalRows[0]!.id}.md`),
      "utf8",
    );
    expect(staged).toContain("anchored_to: Editor Anchor");
    expect(staged).toContain("> The passage the editor selected.");
    expect(staged).toContain("Editor suggestion.");
    expect(staged).not.toContain("intent:");

    expect(await countTable(sourceDocuments)).toBe(1);
    expect(await countTable(sourceProposals)).toBe(1);
    expect(await countTable(compileIntents)).toBe(1);

    const blank = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, aliceToken, {
      body: "   ",
    });
    expect(blank.status).toBe(400);
    expect(blank.body).toMatchObject({ detail: "body is empty" });

    const viewer = await api("POST", `/vaults/${id.vault}/ingest/user-suggestion`, carolToken, {
      body: "Viewer suggestion",
    });
    expect(viewer.status).toBe(403);
  });

  it("promotes exchanges through owner ingest and editor proposals with corrected 404s", async () => {
    const { aliceToken, bobToken, carolToken, malloryToken } = currentFixture();
    const sessionId = await createSessionForTest(
      id.alice,
      "promote-key",
      {
        id: EX_PROMOTE,
        query: "What should be promoted?",
        answer: "Promoted answer body.",
      },
      {
        doc_path: "raw/books/capital.md",
        kind: "document",
        origin_scope: "vault",
        passage: {
          quote: "anchor quote",
          context: "Full paragraph",
          section: null,
          occurrence: 1,
        },
      },
    );
    currentState().clock.set(new Date("2026-07-10T12:01:00.000Z"));
    const editorSessionId = await createSessionForTest(id.bob, "editor-promote-key", {
      id: EX_PROPOSAL,
      query: "What should editors propose?",
      answer: "Proposal answer body.",
    });

    const ownerSourceId = sourceIdForKey(id.vault, `session:${sessionId}:${EX_PROMOTE}`);
    const ownerSourcePath = `raw/sessions/${EX_PROMOTE}-${ownerSourceId}.md`;
    const ownerPromote = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${sessionId}/exchanges/${EX_PROMOTE}/promote`,
      aliceToken,
    );
    expect(ownerPromote.status).toBe(201);
    expect(ownerPromote.body).toEqual({
      mode: "ingested",
      path: ownerSourcePath,
      title: null,
      document_id: ownerSourceId,
      proposal_id: null,
    });
    const promotedMarkdown = await readVaultFile(id.vault, ownerSourcePath);
    const incarnationId = decodeUuid(
      parseFrontmatter(promotedMarkdown).frontmatter.source_incarnation,
    );
    expect(promotedMarkdown).toBe(
      `---\nsource_id: ${ownerSourceId}\nsource_type: session\norigin: session-exchange\nsession_id: 019f4be6-1e00-7607-8809-0a0b0c0d0e0f\nexchange_id: ${EX_PROMOTE}\nsession_query: What should be promoted?\nsource_doc_path: raw/books/capital.md\nsource_anchor: anchor quote\nsource_incarnation: ${incarnationId}\n---\nPromoted answer body. ^p0\n`,
    );
    const promotedRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) =>
            d.select().from(sourceDocuments).where(eq(sourceDocuments.id, ownerSourceId)),
          )
          .pipe(Effect.orDie);
      }),
    );
    expect(promotedRows).toHaveLength(1);
    expect(promotedRows[0]).toMatchObject({
      incarnationId,
      sourceType: "session",
      origin: "session-exchange",
      provenanceSessionId: sessionId,
      provenanceExchangeId: EX_PROMOTE,
      provenanceSessionQuery: "What should be promoted?",
      provenanceSourceDocPath: "raw/books/capital.md",
      provenanceSourceAnchor: "anchor quote",
    });
    expect(await countTable(compileIntents)).toBe(1);

    const ownerMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, aliceToken),
    );
    const ownerReplay = await ownerMcp.call("promote_answer", {
      vault_id: id.vault,
      session_id: sessionId,
      exchange_id: EX_PROMOTE,
    });
    expect(asRecord(ownerReplay.result).structuredContent).toMatchObject({
      mode: "ingested",
      path: ownerSourcePath,
      title: null,
      document_id: promotedRows[0]?.id,
    });

    const editorSourceId = sourceIdForKey(id.vault, `session:${editorSessionId}:${EX_PROPOSAL}`);
    const editorSourcePath = `raw/sessions/${EX_PROPOSAL}-${editorSourceId}.md`;
    const editorMcp = await openMcp(
      currentState().started.url,
      await mcpKey(currentState().started.url, bobToken),
    );
    const editorPromote = await editorMcp.call("promote_answer", {
      vault_id: id.vault,
      session_id: editorSessionId,
      exchange_id: EX_PROPOSAL,
    });
    const editorBody = asRecord(asRecord(editorPromote.result).structuredContent);
    expect(editorBody).toMatchObject({
      mode: "proposed",
      path: editorSourcePath,
      title: null,
    });
    const proposalId = decodeUuid(editorBody.proposal_id);
    const proposalRows = await runDb(
      Effect.gen(function* () {
        const db = yield* testDb;
        return yield* db
          .vault(id.vault)
          .query((d) => d.select().from(sourceProposals).where(eq(sourceProposals.id, proposalId)))
          .pipe(Effect.orDie);
      }),
    );
    expect(proposalRows).toHaveLength(1);
    expect(proposalRows[0]).toMatchObject({
      status: "PENDING",
      contentType: "session",
      title: null,
      destPath: editorSourcePath,
      sourceId: editorSourceId,
    });
    const staged = await readFile(
      join(currentState().storageRoot, "proposals", `${proposalId}.md`),
      "utf8",
    );
    expect(staged).toContain("source_type: session");
    expect(staged).toContain(`exchange_id: ${EX_PROPOSAL}`);
    expect(staged).toContain("Proposal answer body. ^p0");
    expect(await countTable(compileIntents)).toBe(1);

    const editorReplay = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      bobToken,
    );
    expect(editorReplay.status).toBe(201);
    expect(editorReplay.body).toMatchObject({
      mode: "proposed",
      path: editorSourcePath,
      title: null,
      proposal_id: proposalId,
    });

    const viewerDenied = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      carolToken,
    );
    expect(viewerDenied.status).toBe(403);
    const nonMemberDenied = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
      malloryToken,
    );
    expect(nonMemberDenied.status).toBe(403);
    const unauthenticated = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${editorSessionId}/exchanges/${EX_PROPOSAL}/promote`,
    );
    expect(unauthenticated.status).toBe(401);

    const wrongExchange = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${sessionId}/exchanges/${EX_MISSING}/promote`,
      aliceToken,
    );
    expect(wrongExchange.status).toBe(404);
    expect(wrongExchange.body).toMatchObject({ detail: "Exchange not found in session" });

    const missingSession = await api(
      "POST",
      `/vaults/${id.vault}/sessions/00000000-0000-4000-8000-00000000d0ff/exchanges/${EX_ANY}/promote`,
      aliceToken,
    );
    expect(missingSession.status).toBe(404);
    expect(missingSession.body).toMatchObject({ detail: "Session not found" });

    await writeVaultFile(id.vault, "sessions/00000000-0000-4000-8000-00000000d003.jsonl", "");
    const emptySession = await api(
      "POST",
      `/vaults/${id.vault}/sessions/00000000-0000-4000-8000-00000000d003/exchanges/${EX_ANY}/promote`,
      aliceToken,
    );
    expect(emptySession.status).toBe(404);
    expect(emptySession.body).toMatchObject({ detail: "Session not found" });

    const emptyAnswerSessionId = await createSessionForTest(id.alice, "empty-answer-key", {
      id: EX_EMPTY,
      query: "Empty answer",
      answer: "  ",
    });
    const emptyAnswer = await api(
      "POST",
      `/vaults/${id.vault}/sessions/${emptyAnswerSessionId}/exchanges/${EX_EMPTY}/promote`,
      aliceToken,
    );
    expect(emptyAnswer.status).toBe(400);
    expect(emptyAnswer.body).toMatchObject({ detail: "Exchange has no answer yet" });
  });
});
