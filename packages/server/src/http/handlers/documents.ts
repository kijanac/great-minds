import { HttpApiBuilder } from "effect/http-api";

import { DocumentsService } from "../../library/documents.ts";
import { SearchService } from "../../library/search.ts";
import { asMember, MountedGreatMindsApi } from "../handler.ts";

export const DocumentsHandlersLive = HttpApiBuilder.group(
  MountedGreatMindsApi,
  "documents",
  (handlers) =>
    handlers
      .handle("documentTitles", ({ params, payload }) =>
        asMember(DocumentsService, params.vault_id, (documents, grant) =>
          documents.documentTitles(grant, payload.paths),
        ),
      )
      .handle("resolveDocument", ({ params, query }) =>
        asMember(DocumentsService, params.vault_id, (documents, grant) =>
          documents.readDocument(grant, query.path),
        ),
      )
      .handle("readSource", ({ params }) =>
        asMember(DocumentsService, params.vault_id, (documents, grant) =>
          documents.readSource(grant, params.source_id),
        ),
      )
      .handle("searchVault", ({ params, query }) =>
        asMember(SearchService, params.vault_id, (search, grant) =>
          search.search(grant, query.q, query.path),
        ),
      )
      .handle("readChunks", ({ params, query }) =>
        asMember(DocumentsService, params.vault_id, (documents, grant) =>
          documents.readChunks(grant, query),
        ),
      )
      .handle("readLinks", ({ params, query }) =>
        asMember(DocumentsService, params.vault_id, (documents, grant) =>
          documents.readLinks(grant, query),
        ),
      ),
);
