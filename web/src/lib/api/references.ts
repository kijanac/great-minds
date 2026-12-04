import type { IngestedDocument, ReferenceOverview, ReferencePage, Uuid } from "@great-minds/domain";

import { api, run } from "./app";

export type { IngestedDocument, ReferenceOverview, ReferencePage };

export function promoteReference(vaultId: Uuid, path: string): Promise<IngestedDocument> {
  return run(
    api.ingest.promoteReference({
      params: { vault_id: vaultId },
      payload: { path },
    }),
  );
}

export function renameReference(
  referenceId: Uuid,
  title: string | null,
): Promise<ReferenceOverview> {
  return run(
    api.refs.updateReference({ params: { reference_id: referenceId }, payload: { title } }),
  );
}
