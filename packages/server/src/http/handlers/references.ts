import { CurrentAuth } from "@great-minds/domain";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import { parseCanonicalSourceUrl } from "../../sources/source-identity.ts";
import { UserDocumentsService } from "../../sources/user-documents.ts";
import { asUser, jsonResponse, MountedGreatMindsApi } from "../handler.ts";

export const RefsHandlersLive = HttpApiBuilder.group(MountedGreatMindsApi, "refs", (handlers) =>
  handlers
    .handle("createReference", ({ payload }) =>
      Effect.gen(function* () {
        const documents = yield* UserDocumentsService;
        const current = yield* CurrentAuth;
        const canonicalUrl = yield* parseCanonicalSourceUrl(payload.url);
        const result = yield* documents.create(current.user_id, canonicalUrl);
        return result.created ? result.reference : yield* jsonResponse(200, result.reference);
      }),
    )
    .handle("listReferences", ({ query }) =>
      asUser(UserDocumentsService, (documents, userId) => documents.list(userId, query)),
    )
    .handle("resolveReference", ({ query }) =>
      asUser(UserDocumentsService, (documents, userId) => documents.read(userId, query.path)),
    )
    .handle("deleteReference", ({ params }) =>
      asUser(UserDocumentsService, (documents, userId) =>
        documents.delete(userId, params.reference_id),
      ),
    )
    .handle("updateReference", ({ params, payload }) =>
      asUser(UserDocumentsService, (documents, userId) =>
        documents.update(userId, params.reference_id, payload),
      ),
    ),
);
