import type {
  Proposal,
  SourceDocumentPage,
  SourceDocumentSummary,
  Uuid,
} from "@great-minds/domain";

import { api, run } from "./app";
import { inVault } from "./selected-vault";

export type { SourceDocumentPage, SourceDocumentSummary };

export function fetchSourceDocuments(params: {
  source_type?: string;
  search?: string;
  tag?: string;
  limit: number;
  offset?: number;
}): Promise<SourceDocumentPage> {
  const query = {
    limit: params.limit,
    offset: params.offset ?? 0,
    ...(params.source_type !== undefined ? { source_type: params.source_type } : {}),
    ...(params.search !== undefined ? { search: params.search } : {}),
    ...(params.tag !== undefined ? { tag: params.tag } : {}),
  };
  return run(inVault((vault_id) => api.sources.listSources({ params: { vault_id }, query })));
}

export function deleteSourceDocument(sourceId: Uuid): Promise<void> {
  return run(
    inVault((vault_id) => api.sources.deleteSource({ params: { vault_id, source_id: sourceId } })),
  );
}

export function requestSourceDeletion(sourceId: Uuid): Promise<Proposal> {
  return run(
    inVault((vault_id) =>
      api.sources.requestSourceDeletion({ params: { vault_id, source_id: sourceId } }),
    ),
  );
}
