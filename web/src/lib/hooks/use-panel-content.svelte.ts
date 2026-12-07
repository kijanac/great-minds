import type { Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import type { DocumentScope } from "#lib/api/doc.ts";
import { loadPanelContent, panelPlace } from "#lib/panel-content.ts";
import type { SourceRef } from "#lib/types.ts";

export function usePanelContent(
  vaultId: () => Uuid | null,
  selectedCard: () => SourceRef | null,
  scope: DocumentScope = "vault",
) {
  return createQuery(() => {
    const card = selectedCard();
    const place = panelPlace(scope, vaultId());
    return {
      queryKey: [
        place?.scope === "personal" ? "me" : "vault",
        place === null ? null : place.scope === "personal" ? "ref" : place.vaultId,
        "article-panel",
        card?.type,
        card?.document_id,
        card?.label,
        card?.ranges,
        card?.full,
      ],
      queryFn:
        card && place
          ? ({ signal }: { signal: AbortSignal }) => loadPanelContent(card, place, signal)
          : skipToken,
    };
  });
}
