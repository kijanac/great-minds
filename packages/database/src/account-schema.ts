import { sql } from "drizzle-orm";
import type {
  Email,
  FileFingerprint,
  ReplySnapshot,
  SessionOrigin,
  ShareSubjectKind,
  Uuid,
} from "@great-minds/domain";
import {
  check,
  index,
  integer,
  primaryKey,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import {
  boolean,
  boundedText,
  decimalText,
  defineTable,
  instant,
  json,
  jsonArray,
  NOW,
  RANDOM_UUID,
  references,
  sessionIdColumn,
  uuidColumn,
} from "./columns.ts";

export const authCodes = defineTable(
  "auth_codes",
  {
    id: uuidColumn("id").primaryKey(),
    email: boundedText("email", { length: 320 }).$type<Email>().notNull(),
    codeHash: boundedText("code_hash", { length: 64 }).notNull(),
    expiresAt: instant("expires_at").notNull(),
    used: boolean("used").notNull(),
    failedAttempts: integer("failed_attempts").default(0).notNull(),
    clientAddress: text("client_address"),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  (table) => [
    index("ix_auth_codes_email_created_at").on(table.email, table.createdAt),
    index("ix_auth_codes_client_address_created_at")
      .on(table.clientAddress, table.createdAt)
      .where(sql`${table.clientAddress} IS NOT NULL`),
    check("ck_auth_codes_failed_attempts", sql`${table.failedAttempts} >= 0`),
  ],
);

export const users = defineTable(
  "users",
  {
    id: uuidColumn("id").primaryKey(),
    email: boundedText("email", { length: 320 }).$type<Email>(),
    sponsored: boolean("sponsored").notNull().default(false),
    createdAt: instant("created_at").default(NOW).notNull(),
    deletedAt: instant("deleted_at"),
  },
  (table) => [
    uniqueIndex("ix_users_email").on(table.email),
    index("ix_users_deleted_at")
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  ],
);

export const localOwner = defineTable(
  "local_owner",
  {
    id: integer("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.userId, users.id, "local_owner_user_id_fkey", "cascade"),
    check("ck_local_owner_single_row", sql`${table.id} = 1`),
  ],
);

export const apiKeys = defineTable(
  "api_keys",
  {
    id: uuidColumn("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    keyHash: boundedText("key_hash", { length: 64 }).notNull(),
    label: text("label").notNull(),
    revoked: boolean("revoked").notNull(),
    vaultIds: jsonArray("vault_ids").$type<Uuid[]>(),
    canAsk: boolean("can_ask").default(true).notNull(),
    canChange: boolean("can_change").default(true).notNull(),
    expiresAt: instant("expires_at"),
    lastUsedAt: instant("last_used_at"),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.userId, users.id, "api_keys_user_id_fkey", "cascade"),
    uniqueIndex("ix_api_keys_key_hash").on(table.keyHash),
  ],
);

export const webSessions = defineTable(
  "web_sessions",
  {
    id: uuidColumn("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    tokenHash: boundedText("token_hash", { length: 64 }).notNull(),
    browser: text("browser").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
    lastUsedAt: instant("last_used_at").notNull(),
    confirmedAt: instant("confirmed_at").notNull(),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    references(table.userId, users.id, "web_sessions_user_id_fkey", "cascade"),
    uniqueIndex("ix_web_sessions_token_hash").on(table.tokenHash),
    index("ix_web_sessions_user_id").on(table.userId),
  ],
);

export const serverAdmins = defineTable(
  "server_admins",
  {
    userId: uuidColumn("user_id").primaryKey(),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  (table) => [references(table.userId, users.id, "server_admins_user_id_fkey", "cascade")],
);

export const oidcIdentities = defineTable(
  "oidc_identities",
  {
    id: uuidColumn("id").primaryKey(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuidColumn("user_id"),
    email: boundedText("email", { length: 320 }).$type<Email>(),
    name: text("name"),
    access: text("access").$type<"pending" | "granted" | "denied">().notNull(),
    requestedAt: instant("requested_at").notNull(),
    decidedAt: instant("decided_at"),
    decidedBy: uuidColumn("decided_by"),
    refreshToken: text("refresh_token"),
    checkedAt: instant("checked_at"),
  },
  (table) => [
    references(table.userId, users.id, "oidc_identities_user_id_fkey", "cascade"),
    references(table.decidedBy, users.id, "oidc_identities_decided_by_fkey", "set null"),
    uniqueIndex("ix_oidc_identities_issuer_subject").on(table.issuer, table.subject),
    uniqueIndex("ix_oidc_identities_user_id").on(table.userId),
    check("ck_oidc_identities_access", sql`${table.access} in ('pending', 'granted', 'denied')`),
  ],
);

export const signInLinks = defineTable(
  "sign_in_links",
  {
    id: uuidColumn("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    codeHash: boundedText("code_hash", { length: 64 }).notNull(),
    expiresAt: instant("expires_at").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.userId, users.id, "sign_in_links_user_id_fkey", "cascade"),
    uniqueIndex("ix_sign_in_links_code_hash").on(table.codeHash),
  ],
);

export const oauthRecords = defineTable(
  "oauth_records",
  {
    model: text("model").notNull(),
    id: text("id").notNull(),
    payload: text("payload").notNull(),
    grantId: text("grant_id"),
    userCode: text("user_code"),
    uid: text("uid"),
    expiresAt: instant("expires_at"),
  },
  (table) => [
    primaryKey({ columns: [table.model, table.id] }),
    index("ix_oauth_records_grant_id").on(table.grantId),
    index("ix_oauth_records_user_code").on(table.model, table.userCode),
    index("ix_oauth_records_uid").on(table.model, table.uid),
    index("ix_oauth_records_expires_at").on(table.expiresAt),
  ],
);

export const oauthConnections = defineTable(
  "oauth_connections",
  {
    grantId: text("grant_id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    clientId: text("client_id").notNull(),
    clientName: text("client_name"),
    computer: text("computer"),
    canAsk: boolean("can_ask").notNull(),
    canChange: boolean("can_change").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
    lastUsedAt: instant("last_used_at"),
  },
  (table) => [
    references(table.userId, users.id, "oauth_connections_user_id_fkey", "cascade"),
    index("ix_oauth_connections_user_id").on(table.userId),
  ],
);

export const oauthSigningKeys = defineTable(
  "oauth_signing_keys",
  {
    kid: text("kid").primaryKey(),
    sealedKey: text("sealed_key").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
  },
  () => [],
);

export const webauthnCredentials = defineTable(
  "webauthn_credentials",
  {
    id: uuidColumn("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    credentialId: text("credential_id").notNull(),
    publicKey: text("public_key").notNull(),
    signCount: integer("sign_count").default(0).notNull(),
    transports: jsonArray("transports")
      .$type<string[]>()
      .default(sql`'[]'`)
      .notNull(),
    name: text("name").notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
    lastUsedAt: instant("last_used_at"),
  },
  (table) => [
    references(table.userId, users.id, "webauthn_credentials_user_id_fkey", "cascade"),
    unique("uq_webauthn_credentials_credential_id").on(table.credentialId),
  ],
);

export const webauthnChallenges = defineTable(
  "webauthn_challenges",
  {
    challenge: text("challenge").primaryKey(),
    kind: text("kind").notNull(),
    userId: uuidColumn("user_id"),
    expiresAt: instant("expires_at").notNull(),
  },
  (table) => [
    references(table.userId, users.id, "webauthn_challenges_user_id_fkey", "cascade"),
    check("ck_webauthn_challenges_kind", sql`${table.kind} in ('registration', 'authentication')`),
  ],
);

export const llmCostEvents = defineTable(
  "llm_cost_events",
  {
    id: uuidColumn("id").default(RANDOM_UUID).primaryKey(),
    createdAt: instant("created_at").default(NOW).notNull(),
    userId: uuidColumn("user_id"),
    vaultId: uuidColumn("vault_id"),
    eventType: text("event_type").notNull(),
    costUsd: decimalText("cost_usd", { precision: 12, scale: 6 }).notNull(),
    correlationId: text("correlation_id"),
    replyId: uuidColumn("reply_id"),
    sessionId: sessionIdColumn("session_id"),
    phase: text("phase"),
    model: text("model"),
    promptHash: text("prompt_hash"),
    runId: uuidColumn("run_id"),
    promptTokens: integer("prompt_tokens"),
    completionTokens: integer("completion_tokens"),
    generationId: text("generation_id"),
  },
  (table) => [
    references(table.userId, users.id, "llm_cost_events_user_id_fkey", "set null"),
    references(table.replyId, replies.id, "llm_cost_events_reply_id_fkey", "set null"),
    index("ix_llm_cost_events_reply_id").on(table.replyId),
    references(table.sessionId, sessions.id, "llm_cost_events_session_id_fkey", "set null"),
    index("ix_llm_cost_events_session_id").on(table.sessionId),
    // No vault constraint: spend outlives its vault, keeping the deleted vault's id.
    uniqueIndex("uq_llm_cost_events_query_correlation")
      .on(table.eventType, table.correlationId)
      .where(sql`${table.eventType} = 'query.stream' AND ${table.correlationId} IS NOT NULL`),
  ],
);

export const sessions = defineTable(
  "sessions",
  {
    id: sessionIdColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    userId: uuidColumn("user_id").notNull(),
    query: text("query").notNull(),
    title: text("title"),
    origin: json("origin").$type<SessionOrigin>(),
    historySeq: integer("history_seq"),
    historySha256: boundedText("history_sha256", { length: 64 }).$type<FileFingerprint>(),
    createdAt: instant("created_at").notNull(),
    updatedAt: instant("updated_at").notNull(),
    idempotencyKey: text("idempotency_key"),
  },
  (table) => [
    references(table.userId, users.id, "sessions_user_id_fkey", "cascade"),
    unique("uq_sessions_user_idempotency").on(table.userId, table.idempotencyKey),
    index("ix_sessions_updated_at").on(table.updatedAt),
    index("ix_sessions_user_id").on(table.userId),
    index("ix_sessions_vault_id").on(table.vaultId),
    index("ix_sessions_origin_doc_path")
      .on(sql`(${table.origin}->>'doc_path')`)
      .where(sql`${table.origin} IS NOT NULL`),
    index("ix_sessions_origin_session_id")
      .on(sql`(${table.origin}->>'session_id')`)
      .where(sql`${table.origin}->>'kind' = 'answer'`),
    check(
      "sessions_history_receipt_check",
      sql`(${table.historySeq} IS NULL AND ${table.historySha256} IS NULL) OR (${table.historySeq} IS NOT NULL AND ${table.historySha256} IS NOT NULL AND ${table.historySeq} BETWEEN 1 AND ${sql.raw(String(Number.MAX_SAFE_INTEGER))} AND (length(${table.historySha256}) = 64 AND ${table.historySha256} NOT GLOB '*[^0-9a-f]*'))`,
    ),
  ],
);

export const replies = defineTable(
  "replies",
  {
    id: uuidColumn("id").primaryKey(),
    vaultId: uuidColumn("vault_id").notNull(),
    userId: uuidColumn("user_id").notNull(),
    sessionId: sessionIdColumn("session_id").notNull(),
    status: text("status").$type<ReplySnapshot["status"]>().notNull(),
    stopRequested: boolean("stop_requested").default(false).notNull(),
    answer: text("answer").default("").notNull(),
    sources: json("sources")
      .$type<ReplySnapshot["sources"]>()
      .default(sql`'[]'`)
      .notNull(),
    error: text("error"),
    version: integer("version").default(0).notNull(),
    request: json("request").notNull(),
    settlement: json("settlement"),
    dispatchedAt: instant("dispatched_at"),
    generationCursor: integer("generation_cursor").default(0).notNull(),
    activeGenerationStep: integer("active_generation_step"),
    createdAt: instant("created_at").default(NOW).notNull(),
    updatedAt: instant("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.userId, users.id, "replies_user_id_fkey", "cascade"),
    references(table.sessionId, sessions.id, "replies_session_id_fkey", "cascade"),
    index("ix_replies_vault_id").on(table.vaultId),
    index("ix_replies_user_id").on(table.userId),
    index("ix_replies_session_id").on(table.sessionId),
    index("ix_replies_pending_dispatch")
      .on(table.createdAt)
      .where(sql`${table.status} = 'running' AND ${table.dispatchedAt} IS NULL`),
    index("ix_replies_pending_settlement")
      .on(table.createdAt)
      .where(sql`${table.status} = 'settling'`),
    index("ix_replies_pending_admission")
      .on(table.createdAt)
      .where(sql`${table.status} = 'admitting'`),
    uniqueIndex("uq_replies_live_session")
      .on(table.sessionId)
      .where(sql`${table.status} IN ('admitting', 'running', 'settling')`),
    check(
      "replies_status_check",
      sql`${table.status} IN ('admitting', 'running', 'settling', 'completed', 'failed', 'stopped')`,
    ),
    check(
      "replies_settlement_check",
      sql`(${table.status} = 'settling') = (${table.settlement} IS NOT NULL)`,
    ),
    check(
      "ck_replies_state",
      sql`((${table.status} = 'failed') = (${table.error} IS NOT NULL)) AND (${table.status} <> 'admitting' OR (${table.dispatchedAt} IS NULL AND ${table.activeGenerationStep} IS NULL)) AND (${table.activeGenerationStep} IS NULL OR ${table.status} IN ('running', 'settling'))`,
    ),
  ],
);

export const userDocuments = defineTable(
  "user_documents",
  {
    id: uuidColumn("id").primaryKey(),
    userId: uuidColumn("user_id").notNull(),
    filePath: text("file_path").notNull(),
    fileHash: text("file_hash").notNull(),
    bodyHash: text("body_hash").notNull(),
    title: text("title"),
    url: text("url"),
    origin: text("origin"),
    author: text("author"),
    published: text("published"),
    createdAt: instant("created_at").default(NOW).notNull(),
    updatedAt: instant("updated_at").default(NOW).notNull(),
  },
  (table) => [
    references(table.userId, users.id, "user_documents_user_id_fkey", "cascade"),
    unique("user_documents_user_id_file_path_key").on(table.userId, table.filePath),
    index("ix_user_documents_user_id").on(table.userId),
  ],
);

export const shares = defineTable(
  "shares",
  {
    id: uuidColumn("id").primaryKey(),
    token: text("token").notNull(),
    subjectKind: text("subject_kind").$type<ShareSubjectKind>().notNull(),
    subjectId: uuidColumn("subject_id").notNull(),
    createdBy: uuidColumn("created_by").notNull(),
    includeAnnotations: boolean("include_annotations").default(false).notNull(),
    createdAt: instant("created_at").default(NOW).notNull(),
    revokedAt: instant("revoked_at"),
  },
  (table) => [
    references(table.createdBy, users.id, "shares_created_by_fkey", "cascade"),
    uniqueIndex("ix_shares_token").on(table.token),
    uniqueIndex("uq_shares_active_subject")
      .on(table.createdBy, table.subjectKind, table.subjectId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);
