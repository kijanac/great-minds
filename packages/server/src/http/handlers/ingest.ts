import { BadRequest } from "@great-minds/domain";
import { Effect, Stream } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import * as Multipart from "effect/http/Multipart";

import { FileIngestBatches } from "../../sources/file-ingest-batches.ts";
import { IngestService } from "../../sources/ingest.ts";
import { asEditor, asMember, asOwner, jsonResponse, MountedGreatMindsApi } from "../handler.ts";

export const IngestHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "ingest", (handlers) =>
  handlers
    .handle("ingestRaw", ({ params, payload }) =>
      asOwner(IngestService, params.vault_id, (ingest, grant) => ingest.ingestRaw(grant, payload)),
    )
    .handle("promoteReference", ({ params, payload }) =>
      asOwner(IngestService, params.vault_id, (ingest, grant) =>
        Effect.gen(function* () {
          const result = yield* ingest.promoteReference(grant, payload);
          return result.created ? result.document : yield* jsonResponse(200, result.document);
        }),
      ),
    )
    .handle("ingestUserSuggestion", ({ params, payload }) =>
      asEditor(IngestService, params.vault_id, (ingest, grant) =>
        ingest.ingestUserSuggestion(grant, payload),
      ),
    )
    .handle("checkFileIngestDupes", ({ params, payload }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        Effect.map(batches.checkDupes(grant, payload.client_hashes), (existing) => ({
          existing: [...existing],
        })),
      ),
    )
    .handle("createFileIngest", ({ params, payload }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.create(grant, payload.batch_id, payload.files),
      ),
    )
    .handle("getFileIngest", ({ params }) =>
      asMember(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.get(grant, params.batch_id),
      ),
    )
    .handle("resumeFileIngest", ({ params }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.resume(grant, params.batch_id),
      ),
    )
    .handle("uploadFileIngestFile", ({ params, payload }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.upload(grant, params.batch_id, params.hash, uploadedFileContent(payload)),
      ),
    )
    .handle("acknowledgeFileIngestUpload", ({ params }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.acknowledge(grant, params.batch_id, params.hash),
      ),
    )
    .handle("commitFileIngest", ({ params }) =>
      asOwner(FileIngestBatches, params.vault_id, (batches, grant) =>
        batches.commit(grant, params.batch_id),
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
