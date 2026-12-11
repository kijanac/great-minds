import type { Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import type { DocumentScope } from "#lib/api/doc.ts";
import { loadPanelContent, type PanelPlace } from "#lib/panel-content.ts";
import type { SourceRef } from "#lib/types.ts";

export function usePanelContent(
  vaultId: () => Uuid | null,
  selectedCard: () => SourceRef | null,
  scope: DocumentScope = "vault",
) {
  return createQuery(() => {
    const card = selectedCard();
    const vault = scope === "vault" ? vaultId() : null;
    const place: PanelPlace | null =
      scope === "personal" ? { scope } : vault && { scope, vaultId: vault };
    return {
      queryKey: [
        scope === "personal" ? "me" : "vault",
        scope === "personal" ? "ref" : vault,
        "article-panel",
        card?.type,
        card?.document_id,
        card?.label,
        card?.ranges,
        card?.full,
        card?.outline,
      ],
      queryFn:
        card && place
          ? ({ signal }: { signal: AbortSignal }) => run(loadPanelContent(card, place), { signal })
          : skipToken,
    };
  });
}
