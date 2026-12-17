import type { SessionId, Uuid } from "@great-minds/domain";
import { createQuery, skipToken } from "@tanstack/svelte-query";

import { run } from "#lib/api/app.ts";
import { readSession } from "#lib/api/sessions.ts";

export function useSavedSession(sessionId: () => SessionId | null, vaultId: () => Uuid | null) {
  return createQuery(() => {
    const vault = vaultId();
    const session = sessionId();
    return {
      queryKey: ["vault", vault, "session", session],
      staleTime: 0,
      gcTime: 0,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      queryFn:
        session && vault
          ? ({ signal }: { signal: AbortSignal }) => run(readSession(vault, session), { signal })
          : skipToken,
    };
  });
}
