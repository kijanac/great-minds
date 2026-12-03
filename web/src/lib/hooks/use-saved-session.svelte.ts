import type { SessionId, Uuid } from "@great-minds/domain";
import { createQuery } from "@tanstack/svelte-query";

import { loadSession } from "#lib/api/sessions.ts";
import { activeVault } from "#lib/hooks/use-vault.svelte.ts";

export function useSavedSession(
  sessionId: () => SessionId | null,
  vaultId: () => Uuid | null = () => activeVault.id,
) {
  return createQuery(() => {
    const vault = vaultId();
    return {
      queryKey: ["vault", vault, "session", sessionId()],
      staleTime: 0,
      gcTime: 0,
      queryFn: () => loadSession(sessionId()!, vault ?? undefined),
      enabled: !!sessionId() && vault !== null,
    };
  });
}
