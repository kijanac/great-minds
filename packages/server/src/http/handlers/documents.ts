import { CurrentAuth, ServiceUnavailable } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { DocumentsService } from "../../documents.ts";
import { QueryService } from "../../query.ts";
import { VaultAccessService } from "../../vaults.ts";
import { asUser, MountedGreatMindsApi } from "../handler.ts";

export const DocumentsHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "documents",
  (handlers) =>
    handlers
      .handle("resolveDocument", ({ params, query }) =>
        asUser(DocumentsService, (documents, userId) =>
          documents.readDocument(userId, params.vault_id, query.path),
        ),
      )
      .handle("readSource", ({ params }) =>
        asUser(DocumentsService, (documents, userId) =>
          documents.readSource(userId, params.vault_id, params.source_id),
        ),
      )
      .handle("searchVault", ({ params, query }) =>
        Effect.gen(function* () {
          const current = yield* CurrentAuth;
          const access = yield* VaultAccessService;
          yield* access.requireMember(current.user_id, params.vault_id);
          const queries = yield* QueryService;
          return yield* queries
            .search(current.user_id, params.vault_id, query.q, query.path)
            .pipe(
              Effect.catchTag("EmbeddingBatchFailed", (error) =>
                Effect.fail(
                  new ServiceUnavailable({ detail: `Search is unavailable: ${error.message}` }),
                ),
              ),
            );
        }),
      )
      .handle("readChunks", ({ params, query }) =>
        asUser(DocumentsService, (documents, userId) =>
          documents.readChunks(userId, params.vault_id, query),
        ),
      )
      .handle("readLinks", ({ params, query }) =>
        asUser(DocumentsService, (documents, userId) =>
          documents.readLinks(userId, params.vault_id, query),
        ),
      ),
);
