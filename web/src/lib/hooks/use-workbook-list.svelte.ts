import { goto } from "$app/navigation";
import { page } from "$app/state";
import { useQueryClient } from "@tanstack/svelte-query";
import { untrack } from "svelte";

export type WorkbookList = "conversations" | "readings";

const parseList = (value: string | null): WorkbookList | null =>
  value === "conversations" || value === "readings" ? value : null;

type Position = { top: number; find: string };

export function useWorkbookList() {
  const current = $derived(parseList((page.shallow?.url ?? page.url).searchParams.get("list")));
  const client = useQueryClient();
  const key = ["workbook-position"];
  const previous = untrack(() => {
    if (!current) return;
    const saved = client.getQueryData<Position & { list: WorkbookList }>(key);
    client.removeQueries({ queryKey: key });
    return saved?.list === current ? saved : undefined;
  });
  return {
    previous,
    remember(position: Position) {
      if (current) client.setQueryData(key, { list: current, ...position });
    },
    get current() {
      return current;
    },
    open: (list: WorkbookList) =>
      goto(`/?list=${list}`, { shallow: true, state: { listOpened: true } }),
    show: (list: WorkbookList) =>
      goto(`/?list=${list}`, { shallow: true, replace: true, state: page.state }),
    close: () => (page.state.listOpened ? history.back() : goto("/", { shallow: true })),
  };
}
