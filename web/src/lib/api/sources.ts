import type {
  SourceDocumentPage,
  SourceDocumentSummary,
  SourceListQuery,
  Uuid,
} from "@great-minds/domain";

import { api } from "./app";

export type { SourceDocumentPage, SourceDocumentSummary };

export const fetchSourceDocuments = (
  vaultId: Uuid,
  {
    limit,
    offset = 0,
    source_type,
    search,
    tag,
  }: Omit<SourceListQuery, "offset"> & { offset?: number },
) =>
  api.sources.listSources({
    params: { vault_id: vaultId },
    query: {
      limit,
      offset,
      ...(source_type === undefined ? {} : { source_type }),
      ...(search === undefined ? {} : { search }),
      ...(tag === undefined ? {} : { tag }),
    },
  });

export const deleteSourceDocument = (vaultId: Uuid, sourceId: Uuid) =>
  api.sources.deleteSource({ params: { vault_id: vaultId, source_id: sourceId } });

export const requestSourceDeletion = (vaultId: Uuid, sourceId: Uuid) =>
  api.sources.requestSourceDeletion({ params: { vault_id: vaultId, source_id: sourceId } });
