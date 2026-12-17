import { UsageMonth, type UsageQuery } from "@great-minds/domain";
import { createQuery } from "@tanstack/svelte-query";
import { Schema } from "effect";
import { goto } from "$app/navigation";
import { page } from "$app/state";
import { api, run } from "#lib/api/app.ts";
import { auth } from "#lib/auth.svelte.ts";
import { useMe } from "./use-me.svelte.ts";

export function useUsage() {
  const me = useMe({ refreshOnMount: true });
  const current = new Date().toISOString().slice(0, 7);
  const params = $derived((page.shallow?.url ?? page.url).searchParams);
  const requested = $derived(params.get("month"));
  const month = $derived(
    Schema.is(UsageMonth)(requested) && requested <= current ? requested : current,
  );
  const admin = $derived(me.admin && params.get("scope") === "admin");
  const tabs = $derived(
    admin ? ["Activity", "People", "Vaults", "Models"] : ["Activity", "Vaults", "Conversations"],
  );
  const by = $derived(tabs.find((tab) => tab === params.get("by")) ?? "Activity");
  const query = createQuery(() => {
    const query: UsageQuery = { month, scope: admin ? "admin" : "personal" };
    return {
      queryKey: ["usage", auth.userId, query],
      queryFn: ({ signal }) => run(api.costs.getUsage({ query }), { signal }),
      gcTime: 0,
      staleTime: 0,
      retry: false,
    };
  });
  function change(values: Record<string, string>) {
    const search = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(values)) {
      if (v) search.set(k, v);
      else search.delete(k);
    }
    if (search.toString() === params.toString()) return;
    void goto(`/usage?${search}`, { replace: true, reset: false, shallow: true });
  }
  return {
    query,
    current,
    change,
    get view() {
      return { month, admin, by, tabs, day: Number(params.get("day")), canAdmin: me.admin };
    },
  };
}
