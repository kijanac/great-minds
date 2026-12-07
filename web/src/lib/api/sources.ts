import type {
  Proposal,
  SourceDocumentPage,
  SourceDocumentSummary,
  Uuid,
} from "@great-minds/domain";

import { api, run } from "./app";

export type { SourceDocumentPage, SourceDocumentSummary };

export function fetchSourceDocuments(
  vaultId: Uuid,
  params: {
    source_type?: string;
    search?: string;
    tag?: string;
    limit: number;
    offset?: number;
  },
  signal?: AbortSignal,
): Promise<SourceDocumentPage> {
  const query = {
    limit: params.limit,
    offset: params.offset ?? 0,
    ...(params.source_type !== undefined ? { source_type: params.source_type } : {}),
    ...(params.search !== undefined ? { search: params.search } : {}),
    ...(params.tag !== undefined ? { tag: params.tag } : {}),
  };
  return run(api.sources.listSources({ params: { vault_id: vaultId }, query }), { signal });
}

export function deleteSourceDocument(vaultId: Uuid, sourceId: Uuid): Promise<void> {
  return run(api.sources.deleteSource({ params: { vault_id: vaultId, source_id: sourceId } }));
}

export function requestSourceDeletion(vaultId: Uuid, sourceId: Uuid): Promise<Proposal> {
  return run(
    api.sources.requestSourceDeletion({ params: { vault_id: vaultId, source_id: sourceId } }),
  );
}
