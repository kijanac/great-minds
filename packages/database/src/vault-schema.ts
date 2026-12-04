import { sql } from "drizzle-orm";
import type {
  JobResponse,
  PipelineStage,
  PipelineWarning,
  RunOutcome,
  SessionId,
  Uuid,
} from "@great-minds/domain";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import {
  bigint,
  boolean,
  defineTable,
  doublePrecision,
  halfvec,
  jsonArray,
  jsonb,
  NOW,
  RANDOM_UUID,
  references,
  textEnum,
  timestamptz,
  uuidColumn,
  varchar,
} from "./columns.ts";

export const memberRole = textEnum(["EDITOR", "VIEWER"]);

export const proposalStatus = textEnum(["PENDING", "APPROVED", "REJECTED"]);

export const proposalOutcome = textEnum(["APPLIED", "SOURCE_ENDED"]);

export const fileIngestBatchStatus = textEnum([
  "uploading",
  "processing",
  "completed",
  "failed",
  "cancelled",
]);

export const fileIngestFileStatus = textEnum([
  "pending",
  "uploaded",
  "processing",
  "completed",
  "failed",
  "cancelled",
]);

export const vaults = defineTable(
  "vaults",
  {
    id: uuidColumn("id").primaryKey(),
    name: varchar("name", { length: 255 }).notNull(),
    ownerId: uuidColumn("owner_id").notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    deletedAt: timestamptz("deleted_at"),
  },
  (table) => [
    index("ix_vaults_owner_id").on(table.ownerId),
    index("ix_vaults_deleted_at")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  ],
);

export const compileCacheEntries = defineTable(
  "compile_cache_entries",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    phase: text("phase").notNull(),
    cacheKey: text("cache_key").notNull(),
    value: jsonb("value").notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "compile_cache_entries_vault_id_fkey", "cascade"),
    unique("compile_cache_entries_vault_id_phase_cache_key_key").on(
      table.vaultId,
      table.phase,
      table.cacheKey,
    ),
    index("ix_compile_cache_entries_vault_id").on(table.vaultId),
  ],
);

export const prompts = defineTable("prompts", {
  hash: text("hash").primaryKey(),
  content: text("content").notNull(),
  firstSeen: timestamptz("first_seen").default(NOW).notNull(),
});

export const vaultMemberships = defineTable(
  "vault_memberships",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    userId: uuidColumn("user_id").notNull(),
    role: memberRole("role").notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "vault_memberships_vault_id_fkey", "cascade"),
    unique("vault_memberships_vault_id_user_id_key").on(table.vaultId, table.userId),
  ],
);

export const pipelineRuns = defineTable(
  "pipeline_runs",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    trigger: text("trigger").$type<JobResponse["trigger"]>().notNull(),
    status: text("status").$type<JobResponse["status"]>().notNull(),
    currentPhase: text("current_phase").notNull(),
    phaseStatus: text("phase_status").notNull(),
    stages: jsonb("stages")
      .$type<readonly PipelineStage[]>()
      .default(sql`'[]'`)
      .notNull(),
    warnings: jsonb("warnings")
      .$type<readonly PipelineWarning[]>()
      .default(sql`'[]'`)
      .notNull(),
    outcome: jsonb("outcome").$type<RunOutcome>(),
    error: text("error"),
    compileIntentId: uuidColumn("compile_intent_id"),
    activeTaskId: uuidColumn("active_task_id"),
    activeTaskType: text("active_task_type"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
    completedAt: timestamptz("completed_at"),
  },
  (table) => [
    references(table.vaultId, vaults.id, "pipeline_runs_vault_id_fkey", "cascade"),
    index("ix_pipeline_runs_vault_id").on(table.vaultId),
    index("ix_pipeline_runs_compile_intent_id").on(table.compileIntentId),
  ],
);

export const fileIngestBatches = defineTable(
  "file_ingest_batches",
  {
    id: uuidColumn("id").primaryKey(),
    createdBy: uuidColumn("created_by").notNull(),
    status: fileIngestBatchStatus("status").notNull(),
    error: text("error"),
    expiresAt: timestamptz("expires_at").notNull(),
    committedAt: timestamptz("committed_at"),
    completedAt: timestamptz("completed_at"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.id, pipelineRuns.id, "file_ingest_batches_id_fkey", "cascade"),
    index("ix_file_ingest_batches_status_expires_at").on(table.status, table.expiresAt),
  ],
);

export const fileIngestFiles = defineTable(
  "file_ingest_files",
  {
    batchId: uuidColumn("batch_id").notNull(),
    hash: varchar("hash", { length: 64 }).notNull(),
    position: integer("position").notNull(),
    name: text("name").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    mimetype: text("mimetype").notNull(),
    needsCompile: boolean("needs_compile").notNull(),
    sourceIncarnationId: uuidColumn("source_incarnation_id"),
    status: fileIngestFileStatus("status").notNull(),
    error: text("error"),
    uploadedAt: timestamptz("uploaded_at"),
    completedAt: timestamptz("completed_at"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.batchId, fileIngestBatches.id, "file_ingest_files_batch_id_fkey", "cascade"),
    references(
      table.sourceIncarnationId,
      sourceIncarnations.id,
      "file_ingest_files_source_incarnation_id_fkey",
      "cascade",
    ),
    primaryKey({ columns: [table.batchId, table.hash] }),
    unique("uq_file_ingest_files_batch_position").on(table.batchId, table.position),
    check("ck_file_ingest_files_position_nonnegative", sql`${table.position} >= 0`),
    check("ck_file_ingest_files_name_nonempty", sql`length(${table.name}) > 0`),
    check("ck_file_ingest_files_size_nonnegative", sql`${table.size} >= 0`),
    check(
      "ck_file_ingest_files_hash_sha256",
      sql`(length(${table.hash}) = 64 AND ${table.hash} NOT GLOB '*[^0-9a-f]*')`,
    ),
  ],
);

export const urlIngestRequests = defineTable(
  "url_ingest_requests",
  {
    id: uuidColumn("id").primaryKey(),
    createdBy: uuidColumn("created_by").notNull(),
    canonicalUrl: text("canonical_url").notNull(),
    sourceIncarnationId: uuidColumn("source_incarnation_id"),
    origin: text("origin"),
    dispatchedAt: timestamptz("dispatched_at"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.id, pipelineRuns.id, "url_ingest_requests_id_fkey", "cascade"),
    references(
      table.sourceIncarnationId,
      sourceIncarnations.id,
      "url_ingest_requests_source_incarnation_id_fkey",
      "cascade",
    ),
    index("ix_url_ingest_requests_pending")
      .on(table.createdAt)
      .where(sql`${table.dispatchedAt} IS NULL`),
  ],
);

export const compileIntents = defineTable(
  "compile_intents",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    pipelineRunId: uuidColumn("pipeline_run_id"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    dispatchedAt: timestamptz("dispatched_at"),
    satisfiedAt: timestamptz("satisfied_at"),
  },
  (table) => [
    references(table.vaultId, vaults.id, "compile_intents_vault_id_fkey", "cascade"),
    references(
      table.pipelineRunId,
      pipelineRuns.id,
      "compile_intents_pipeline_run_id_fkey",
      "set null",
    ),
    uniqueIndex("ix_compile_intents_one_pending")
      .on(table.vaultId)
      .where(sql`${table.dispatchedAt} IS NULL`),
    index("ix_compile_intents_pending")
      .on(table.createdAt)
      .where(sql`${table.dispatchedAt} IS NULL`),
    index("ix_compile_intents_pipeline_run_id").on(table.pipelineRunId),
  ],
);

export const searchIndex = defineTable(
  "search_index",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    path: text("path").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    heading: text("heading").notNull(),
    body: text("body").notNull(),
    contentHash: text("content_hash").notNull(),
    embedding: halfvec("embedding", { dimensions: 1024 }),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "search_index_vault_id_fkey", "cascade"),
    unique("search_index_vault_id_path_chunk_index_key").on(
      table.vaultId,
      table.path,
      table.chunkIndex,
    ),
    index("ix_search_index_vault_id").on(table.vaultId),
  ],
);

export const sourceIncarnations = defineTable(
  "source_incarnations",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    sourceId: uuidColumn("source_id").notNull(),
    vaultId: uuidColumn("vault_id").notNull(),
    filePath: text("file_path").notNull(),
    deletedAt: timestamptz("deleted_at"),
    attemptCount: integer("attempt_count").default(0).notNull(),
    lastAttemptAt: timestamptz("last_attempt_at"),
    completedAt: timestamptz("completed_at"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "source_incarnations_vault_id_fkey", "cascade"),
    unique("source_incarnations_identity").on(table.id, table.sourceId, table.vaultId),
    uniqueIndex("source_incarnations_active_source")
      .on(table.sourceId)
      .where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex("source_incarnations_active_path")
      .on(table.vaultId, table.filePath)
      .where(sql`${table.deletedAt} IS NULL`),
    index("source_incarnations_pending_cleanup")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL AND ${table.completedAt} IS NULL`),
    check(
      "source_incarnations_cleanup_requires_deletion",
      sql`${table.deletedAt} IS NOT NULL OR (${table.attemptCount} = 0 AND ${table.lastAttemptAt} IS NULL AND ${table.completedAt} IS NULL)`,
    ),
  ],
);

export const sourceDocuments = defineTable(
  "source_documents",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    incarnationId: uuidColumn("incarnation_id").notNull(),
    filePath: text("file_path").notNull(),
    fileHash: text("file_hash").notNull(),
    bodyHash: text("body_hash").notNull(),
    clientHash: text("client_hash"),
    etag: text("etag"),
    sourceType: text("source_type").notNull(),
    url: text("url"),
    canonicalUrl: text("canonical_url"),
    origin: text("origin"),
    provenanceSessionId: text("provenance_session_id").$type<SessionId>(),
    provenanceExchangeId: text("provenance_exchange_id"),
    provenanceSessionQuery: text("provenance_session_query"),
    provenanceSourceDocPath: text("provenance_source_doc_path"),
    provenanceSourceAnchor: text("provenance_source_anchor"),
    provenanceAnchoredTo: text("provenance_anchored_to"),
    provenanceAnchoredSection: text("provenance_anchored_section"),
    provenanceIntent: text("provenance_intent"),
    title: text("title"),
    precis: text("precis"),
    author: text("author"),
    publishedDate: text("published_date"),
    genre: text("genre"),
    tags: jsonArray("tags")
      .$type<string[]>()
      .default(sql`'[]'`)
      .notNull(),
    derivedExtras: jsonb("derived_extras")
      .$type<Readonly<Record<string, unknown>>>()
      .default(sql`'{}'`)
      .notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "source_documents_vault_id_fkey", "cascade"),
    foreignKey({
      columns: [table.incarnationId, table.id, table.vaultId],
      foreignColumns: [
        sourceIncarnations.id,
        sourceIncarnations.sourceId,
        sourceIncarnations.vaultId,
      ],
      name: "source_documents_incarnation_fkey",
    }),
    unique("source_documents_vault_id_file_path_key").on(table.vaultId, table.filePath),
    uniqueIndex("uq_source_documents_vault_canonical_url")
      .on(table.vaultId, table.canonicalUrl)
      .where(sql`${table.canonicalUrl} IS NOT NULL`),
    index("ix_source_documents_vault_client_hash")
      .on(table.vaultId, table.clientHash)
      .where(sql`${table.clientHash} IS NOT NULL`),
    index("ix_source_documents_vault_id").on(table.vaultId),
    check(
      "ck_source_documents_derived_extras_object",
      sql`json_type(${table.derivedExtras}) = 'object'`,
    ),
  ],
);

export const sourceProposals = defineTable(
  "source_proposals",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    userId: uuidColumn("user_id").notNull(),
    status: proposalStatus("status").notNull(),
    contentType: varchar("content_type", { length: 50 }).notNull(),
    title: text("title"),
    author: text("author"),
    destPath: text("dest_path").notNull(),
    sourceId: uuidColumn("source_id").notNull(),
    sourceIncarnationId: uuidColumn("source_incarnation_id"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    reviewedAt: timestamptz("reviewed_at"),
    completedAt: timestamptz("completed_at"),
    outcome: proposalOutcome("outcome"),
  },
  (table) => [
    references(table.vaultId, vaults.id, "source_proposals_vault_id_fkey", "cascade"),
    references(
      table.sourceIncarnationId,
      sourceIncarnations.id,
      "source_proposals_source_incarnation_id_fkey",
    ),
    index("ix_source_proposals_source_id").on(table.sourceId),
    index("ix_source_proposals_vault_id").on(table.vaultId),
    index("source_proposals_unfinished_review")
      .on(table.reviewedAt)
      .where(sql`${table.reviewedAt} IS NOT NULL AND ${table.completedAt} IS NULL`),
    check(
      "source_proposals_review_progress",
      sql`(${table.status} <> 'PENDING' OR ${table.reviewedAt} IS NULL) AND (${table.reviewedAt} IS NOT NULL OR ${table.completedAt} IS NULL)`,
    ),
    check(
      "source_proposals_outcome",
      sql`(${table.outcome} IS NOT NULL) = (${table.status} = 'APPROVED' AND ${table.completedAt} IS NOT NULL)`,
    ),
  ],
);

export const ideas = defineTable(
  "ideas",
  {
    ideaId: uuidColumn("idea_id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    documentId: uuidColumn("document_id").notNull(),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    description: text("description").notNull(),
    embedding: halfvec("embedding", { dimensions: 1024 }),
    embeddingModel: text("embedding_model"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "ideas_vault_id_fkey", "cascade"),
    references(table.documentId, sourceDocuments.id, "ideas_document_id_fkey", "cascade"),
    index("ix_ideas_vault_id").on(table.vaultId),
    index("ix_ideas_document_id").on(table.documentId),
  ],
);

export const topicProposals = defineTable(
  "topic_proposals",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    documentId: uuidColumn("document_id").notNull(),
    askKey: text("ask_key").notNull(),
    position: integer("position").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    inclusionTest: text("inclusion_test").notNull(),
    ideaIds: jsonArray("idea_ids").$type<Uuid[]>().notNull(),
    embedding: halfvec("embedding", { dimensions: 1024 }).notNull(),
    paired: boolean("paired").default(false).notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "topic_proposals_vault_id_fkey", "cascade"),
    references(table.documentId, sourceDocuments.id, "topic_proposals_document_id_fkey", "cascade"),
    unique("topic_proposals_document_answer_position_key").on(
      table.documentId,
      table.askKey,
      table.position,
    ),
    index("ix_topic_proposals_vault_id").on(table.vaultId),
  ],
);

export const topicCandidates = defineTable(
  "topic_candidates",
  {
    vaultId: uuidColumn("vault_id").notNull(),
    lowerId: uuidColumn("lower_id").notNull(),
    higherId: uuidColumn("higher_id").notNull(),
    similarity: doublePrecision("similarity").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.lowerId, table.higherId] }),
    references(table.lowerId, topicProposals.id, "topic_candidates_lower_id_fkey", "cascade"),
    references(table.higherId, topicProposals.id, "topic_candidates_higher_id_fkey", "cascade"),
    check("topic_candidates_ordered", sql`${table.lowerId} < ${table.higherId}`),
    index("ix_topic_candidates_vault_id").on(table.vaultId),
    index("ix_topic_candidates_higher_id").on(table.higherId),
  ],
);

export const anchors = defineTable(
  "anchors",
  {
    ideaId: uuidColumn("idea_id").notNull(),
    position: integer("position").notNull(),
    claim: text("claim").notNull(),
    quote: text("quote").notNull(),
    chunkIndex: integer("chunk_index"),
  },
  (table) => [
    references(table.ideaId, ideas.ideaId, "anchors_idea_id_fkey", "cascade"),
    primaryKey({ columns: [table.ideaId, table.position] }),
  ],
);

export const topics = defineTable(
  "topics",
  {
    topicId: uuidColumn("topic_id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    slug: text("slug").notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    articleStatus: text("article_status").default("no_article").notNull(),
    compiledFromHash: text("compiled_from_hash"),
    renderedFromHash: text("rendered_from_hash"),
    supersedes: uuidColumn("supersedes"),
    supersededBy: uuidColumn("superseded_by"),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "topics_vault_id_fkey", "cascade"),
    check(
      "ck_topics_article_status",
      sql`${table.articleStatus} in ('no_article', 'rendered', 'needs_revision', 'archived')`,
    ),
    index("ix_topics_vault_id").on(table.vaultId),
    unique("topics_vault_id_slug_key").on(table.vaultId, table.slug),
  ],
);

export const topicMembership = defineTable(
  "topic_membership",
  {
    topicId: uuidColumn("topic_id").notNull(),
    ideaId: uuidColumn("idea_id").notNull(),
  },
  (table) => [
    references(table.topicId, topics.topicId, "topic_membership_topic_id_fkey", "cascade"),
    references(table.ideaId, ideas.ideaId, "topic_membership_idea_id_fkey", "cascade"),
    primaryKey({ columns: [table.topicId, table.ideaId] }),
  ],
);

export const topicLinks = defineTable(
  "topic_links",
  {
    sourceTopicId: uuidColumn("source_topic_id").notNull(),
    targetTopicId: uuidColumn("target_topic_id").notNull(),
  },
  (table) => [
    references(table.sourceTopicId, topics.topicId, "topic_links_source_topic_id_fkey", "cascade"),
    references(table.targetTopicId, topics.topicId, "topic_links_target_topic_id_fkey", "cascade"),
    primaryKey({ columns: [table.sourceTopicId, table.targetTopicId] }),
  ],
);

export const topicRelated = defineTable(
  "topic_related",
  {
    topicId: uuidColumn("topic_id").notNull(),
    relatedTopicId: uuidColumn("related_topic_id").notNull(),
    sharedDocuments: integer("shared_documents").notNull(),
    jaccard: doublePrecision("jaccard").notNull(),
  },
  (table) => [
    references(table.topicId, topics.topicId, "topic_related_topic_id_fkey", "cascade"),
    references(
      table.relatedTopicId,
      topics.topicId,
      "topic_related_related_topic_id_fkey",
      "cascade",
    ),
    primaryKey({ columns: [table.topicId, table.relatedTopicId] }),
  ],
);

export const wikiArticles = defineTable(
  "wiki_articles",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    topicId: uuidColumn("topic_id").notNull(),
    filePath: text("file_path").notNull(),
    fileHash: text("file_hash").notNull(),
    bodyHash: text("body_hash").notNull(),
    title: text("title").notNull(),
    precis: text("precis").notNull(),
    createdAt: timestamptz("created_at").default(NOW).notNull(),
    updatedAt: timestamptz("updated_at").default(NOW).notNull(),
    renderRunId: uuidColumn("render_run_id"),
    addedRunId: uuidColumn("added_run_id"),
    changedRunId: uuidColumn("changed_run_id"),
    archivedRunId: uuidColumn("archived_run_id"),
    archived: boolean("archived").default(false).notNull(),
    tags: jsonArray("tags")
      .$type<string[]>()
      .default(sql`'[]'`)
      .notNull(),
  },
  (table) => [
    references(table.vaultId, vaults.id, "wiki_articles_vault_id_fkey", "cascade"),
    references(table.topicId, topics.topicId, "wiki_articles_topic_id_fkey", "cascade"),
    references(
      table.renderRunId,
      pipelineRuns.id,
      "fk_wiki_articles_render_run_id_pipeline_runs",
      "set null",
    ),
    unique("wiki_articles_topic_id_key").on(table.topicId),
    index("ix_wiki_articles_vault_id").on(table.vaultId),
    index("ix_wiki_articles_render_run_id")
      .on(table.renderRunId)
      .where(sql`${table.renderRunId} IS NOT NULL`),
  ],
);

export const backlinks = defineTable(
  "backlinks",
  {
    sourceArticleId: uuidColumn("source_article_id").notNull(),
    targetArticleId: uuidColumn("target_article_id").notNull(),
  },
  (table) => [
    references(
      table.sourceArticleId,
      wikiArticles.id,
      "backlinks_source_article_id_fkey",
      "cascade",
    ),
    references(
      table.targetArticleId,
      wikiArticles.id,
      "backlinks_target_article_id_fkey",
      "cascade",
    ),
    primaryKey({ columns: [table.sourceArticleId, table.targetArticleId] }),
    index("ix_backlinks_target_article_id").on(table.targetArticleId),
  ],
);
