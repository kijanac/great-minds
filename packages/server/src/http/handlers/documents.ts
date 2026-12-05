import { HttpApiBuilder } from "effect/http-api";

import { DocumentsService } from "../../library/documents.ts";
import { SearchService } from "../../library/search.ts";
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
        asUser(SearchService, (search, userId) =>
          search.search(userId, params.vault_id, query.q, query.path),
        ),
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
