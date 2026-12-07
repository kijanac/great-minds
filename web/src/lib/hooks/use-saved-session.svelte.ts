import type { SessionId, Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { loadSession } from "#lib/api/sessions.ts";
import { activeVault } from "#lib/hooks/use-vault.svelte.ts";

export function useSavedSession(
  sessionId: () => SessionId | null,
  vaultId: () => Uuid | null = () => activeVault.id,
) {
  return createQuery(() => {
    const vault = vaultId();
    const session = sessionId();
    return {
      queryKey: ["vault", vault, "session", session],
      staleTime: 0,
      gcTime: 0,
      queryFn: session && vault ? () => loadSession(vault, session) : skipToken,
    };
  });
}
