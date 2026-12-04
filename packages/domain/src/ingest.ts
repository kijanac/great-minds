import { Effect, Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as HttpApiSchema from "effect/http-api/HttpApiSchema";

import { AuthMiddleware, Requires, UsesModels } from "./access.ts";
import { BadRequest, Conflict, Forbidden, NotFound, Validation } from "./errors.ts";
import { JobResponse } from "./jobs.ts";
import { FileFingerprint, IsoDateTime, RawSourcePath, Uuid } from "./primitives.ts";
import { ReferencePromote } from "./references.ts";
import { VaultIdParams } from "./vaults.ts";

const UPLOAD_KINDS: Readonly<Record<string, "text" | "html" | "office">> = {
  ".md": "text",
  ".markdown": "text",
  ".txt": "text",
  ".text": "text",
  ".csv": "text",
  ".json": "text",
  ".xml": "text",
  ".html": "html",
  ".htm": "html",
  ".pdf": "office",
  ".docx": "office",
  ".pptx": "office",
  ".xlsx": "office",
  ".odt": "office",
  ".odp": "office",
  ".ods": "office",
};

export const uploadKind = (filename: string, mimetype: string) => {
  const suffixAt = filename.lastIndexOf(".");
  const kind = suffixAt < 0 ? "text" : UPLOAD_KINDS[filename.slice(suffixAt).toLowerCase()];
  if (kind !== undefined) return kind;
  return mimetype.toLowerCase().includes("text/html") ? "html" : null;
};

export const IngestedDocument = Schema.Struct({
  id: Uuid,
  file_path: Schema.String,
});
export type IngestedDocument = typeof IngestedDocument.Type;

export const RawSource = Schema.Struct({
  content: Schema.String,
  dest: RawSourcePath,
  origin: Schema.optionalKey(Schema.String),
});
export type RawSource = typeof RawSource.Type;

export const UserSuggestion = Schema.Struct({
  body: Schema.String,
  anchored_to: Schema.String.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(""))),
  anchored_section: Schema.String.pipe(Schema.withDecodingDefaultTypeKey(Effect.succeed(""))),
});
export type UserSuggestion = typeof UserSuggestion.Type;

export const UserSuggestionResult = Schema.Struct({
  ...IngestedDocument.fields,
  mode: Schema.Literals(["ingested", "proposed"]),
});
export type UserSuggestionResult = typeof UserSuggestionResult.Type;

export const FileIngestFileInput = Schema.Struct({
  name: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  size: Schema.Number.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  hash: FileFingerprint,
  mimetype: Schema.optionalKey(Schema.String),
});
export type FileIngestFileInput = typeof FileIngestFileInput.Type;

export const CheckDupesRequest = Schema.Struct({
  client_hashes: Schema.Array(FileFingerprint),
});
export type CheckDupesRequest = typeof CheckDupesRequest.Type;

export const CheckDupesResponse = Schema.Struct({
  existing: Schema.Array(FileFingerprint),
});
export type CheckDupesResponse = typeof CheckDupesResponse.Type;

export const FileIngestBatchCreate = Schema.Struct({
  batch_id: Uuid,
  files: Schema.Array(FileIngestFileInput),
});
export type FileIngestBatchCreate = typeof FileIngestBatchCreate.Type;

export const FileIngestUploadTarget = Schema.Union([
  Schema.Struct({
    hash: FileFingerprint,
    transport: Schema.Literal("api"),
  }),
  Schema.Struct({
    hash: FileFingerprint,
    transport: Schema.Literal("presigned"),
    url: Schema.String,
  }),
]);
export type FileIngestUploadTarget = typeof FileIngestUploadTarget.Type;

export const FileIngestBatchStatus = Schema.Literals([
  "uploading",
  "processing",
  "completed",
  "failed",
  "cancelled",
]);
export type FileIngestBatchStatus = typeof FileIngestBatchStatus.Type;

export const FileIngestFileStatus = Schema.Literals([
  "pending",
  "uploaded",
  "processing",
  "completed",
  "failed",
  "cancelled",
]);
export type FileIngestFileStatus = typeof FileIngestFileStatus.Type;

export const FileIngestFile = Schema.Struct({
  name: Schema.String,
  size: Schema.Number,
  hash: FileFingerprint,
  mimetype: Schema.String,
  status: FileIngestFileStatus,
  error: Schema.NullOr(Schema.String),
  source_id: Schema.NullOr(Uuid),
});
export type FileIngestFile = typeof FileIngestFile.Type;

export const FileIngestBatch = Schema.Struct({
  id: Uuid,
  vault_id: Uuid,
  created_by: Uuid,
  status: FileIngestBatchStatus,
  error: Schema.NullOr(Schema.String),
  expires_at: IsoDateTime,
  files: Schema.Array(FileIngestFile),
  targets: Schema.Array(FileIngestUploadTarget),
});
export type FileIngestBatch = typeof FileIngestBatch.Type;

export const IngestApi = HttpApiGroup.make("ingest")
  .add(
    HttpApiEndpoint.post("ingestRaw", "/vaults/:vault_id/ingest", {
      params: VaultIdParams,
      payload: RawSource,
      success: IngestedDocument.pipe(HttpApiSchema.status("Created")),
      error: [Forbidden, Conflict, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("promoteReference", "/vaults/:vault_id/ingest/reference", {
      params: VaultIdParams,
      payload: ReferencePromote,
      success: [IngestedDocument.pipe(HttpApiSchema.status("Created")), IngestedDocument],
      error: [BadRequest, Forbidden, NotFound, Conflict, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("ingestUserSuggestion", "/vaults/:vault_id/ingest/user-suggestion", {
      params: VaultIdParams,
      payload: UserSuggestion,
      success: UserSuggestionResult.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, Conflict, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.post("checkFileIngestDupes", "/vaults/:vault_id/file-ingests/check-dupes", {
      params: VaultIdParams,
      payload: CheckDupesRequest,
      success: CheckDupesResponse,
      error: [Forbidden, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.post("createFileIngest", "/vaults/:vault_id/file-ingests", {
      params: VaultIdParams,
      payload: FileIngestBatchCreate,
      success: FileIngestBatch.pipe(HttpApiSchema.status("Created")),
      error: [BadRequest, Forbidden, Conflict, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
    HttpApiEndpoint.get("getFileIngest", "/vaults/:vault_id/file-ingests/:batch_id", {
      params: {
        vault_id: Uuid,
        batch_id: Uuid,
      },
      success: FileIngestBatch,
      error: [Forbidden, NotFound, Validation],
    }).annotate(Requires, "read"),
    HttpApiEndpoint.post("resumeFileIngest", "/vaults/:vault_id/file-ingests/:batch_id/resume", {
      params: {
        vault_id: Uuid,
        batch_id: Uuid,
      },
      success: FileIngestBatch,
      error: [BadRequest, Forbidden, NotFound, Validation],
    }).annotate(Requires, "change"),
    HttpApiEndpoint.post(
      "uploadFileIngestFile",
      "/vaults/:vault_id/file-ingests/:batch_id/files/:hash",
      {
        params: {
          vault_id: Uuid,
          batch_id: Uuid,
          hash: FileFingerprint,
        },
        payload: Schema.Struct({}).pipe(HttpApiSchema.asMultipartStream()),
        success: HttpApiSchema.NoContent,
        error: [BadRequest, Forbidden, NotFound, Validation],
      },
    ).annotate(Requires, "change"),
    HttpApiEndpoint.post(
      "acknowledgeFileIngestUpload",
      "/vaults/:vault_id/file-ingests/:batch_id/files/:hash/complete",
      {
        params: {
          vault_id: Uuid,
          batch_id: Uuid,
          hash: FileFingerprint,
        },
        success: HttpApiSchema.NoContent,
        error: [BadRequest, Forbidden, NotFound, Validation],
      },
    ).annotate(Requires, "change"),
    HttpApiEndpoint.post("commitFileIngest", "/vaults/:vault_id/file-ingests/:batch_id/commit", {
      params: {
        vault_id: Uuid,
        batch_id: Uuid,
      },
      success: JobResponse,
      error: [BadRequest, Forbidden, NotFound, Validation],
    })
      .annotate(Requires, "change")
      .annotate(UsesModels, true),
  )
  .middleware(AuthMiddleware);
