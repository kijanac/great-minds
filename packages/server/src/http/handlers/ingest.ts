import { BadRequest, CurrentAuth } from "@great-minds/domain";
import { Effect, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Multipart from "effect/http/Multipart";

import { FileIngestBatches } from "../../sources/file-ingest-batches.ts";
import { IngestService } from "../../sources/ingest.ts";
import { asUser, jsonResponse, MountedGreatMindsApi } from "../handler.ts";

export const IngestHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "ingest", (handlers) =>
  handlers
    .handle("ingestRaw", ({ params, payload }) =>
      asUser(IngestService, (ingest, userId) => ingest.ingestRaw(userId, params.vault_id, payload)),
    )
    .handle("promoteReference", ({ params, payload }) =>
      Effect.gen(function* () {
        const ingest = yield* IngestService;
        const current = yield* CurrentAuth;
        const result = yield* ingest.promoteReference(current.user_id, params.vault_id, payload);
        return result.created ? result.document : yield* jsonResponse(200, result.document);
      }),
    )
    .handle("ingestUserSuggestion", ({ params, payload }) =>
      asUser(IngestService, (ingest, userId) =>
        ingest.ingestUserSuggestion(userId, params.vault_id, payload),
      ),
    )
    .handle("checkFileIngestDupes", ({ params, payload }) =>
      Effect.gen(function* () {
        const batches = yield* FileIngestBatches;
        const current = yield* CurrentAuth;
        const existing = yield* batches.checkDupes(
          current.user_id,
          params.vault_id,
          payload.client_hashes,
        );
        return { existing: [...existing] };
      }),
    )
    .handle("createFileIngest", ({ params, payload }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.create(userId, params.vault_id, payload.batch_id, payload.files),
      ),
    )
    .handle("getFileIngest", ({ params }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.get(userId, params.vault_id, params.batch_id),
      ),
    )
    .handle("resumeFileIngest", ({ params }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.resume(userId, params.vault_id, params.batch_id),
      ),
    )
    .handle("uploadFileIngestFile", ({ params, payload }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.upload(
          userId,
          params.vault_id,
          params.batch_id,
          params.hash,
          uploadedFileContent(payload),
        ),
      ),
    )
    .handle("acknowledgeFileIngestUpload", ({ params }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.acknowledge(userId, params.vault_id, params.batch_id, params.hash),
      ),
    )
    .handle("commitFileIngest", ({ params }) =>
      asUser(FileIngestBatches, (batches, userId) =>
        batches.commit(userId, params.vault_id, params.batch_id),
      ),
    ),
);

const invalidMultipart = () => new BadRequest({ detail: "Invalid multipart upload" });

const uploadedPartContent = (part: Multipart.Part) =>
  Multipart.isFile(part) && part.key === "file" && part.name.length > 0
    ? part.content.pipe(Stream.mapError(invalidMultipart))
    : Stream.fail(new BadRequest({ detail: "Uploaded file must have a filename" }));

const uploadedFileContent = (parts: Stream.Stream<Multipart.Part, Multipart.MultipartError>) =>
  parts.pipe(
    Stream.mapError(invalidMultipart),
    Stream.take(1),
    Stream.flatMap(uploadedPartContent),
  );
