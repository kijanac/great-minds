import { createQuery } from "@tanstack/svelte-query";

import { fetchMe } from "#lib/api/auth.ts";
import { auth } from "#lib/auth.svelte.ts";

export const unsponsoredNotice =
  "This account can read but can't ask or add documents. Ask whoever runs this Great Minds server to sponsor it.";

export function useMe({ refreshOnMount = false } = {}) {
  const me = createQuery(() => ({
    queryKey: ["me", auth.userId],
    queryFn: ({ signal }) => fetchMe(signal),
    enabled: auth.isAuthenticated,
    staleTime: 5 * 60 * 1000,
    refetchOnMount: refreshOnMount ? "always" : true,
  }));
  return {
    get canUseModels() {
      return me.data?.can_use_models ?? true;
    },
    get admin() {
      return me.data?.admin ?? false;
    },
  };
}
