import { createQuery } from "@tanstack/svelte-query";

import { api, run } from "#lib/api/app.ts";
import { API_BASE } from "#lib/api/base-url.ts";

export const providerSignInUrl = (next: string, confirm = false) => {
  const params = new URLSearchParams({ next });
  if (confirm) params.set("confirm", "1");
  return `${API_BASE}/auth/oidc/start?${params}`;
};

export const signInMethodsQuery = {
  queryKey: ["sign-in-methods"],
  queryFn: () => run(api.auth.signInMethods()),
  staleTime: Infinity,
};

export function useSignInMethods() {
  return createQuery(() => signInMethodsQuery);
}
