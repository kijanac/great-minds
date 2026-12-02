import { goto } from "$app/navigation";
import { page } from "$app/state";

export type WorkbookList = "conversations" | "readings";

const parseList = (value: string | null): WorkbookList | null =>
  value === "conversations" || value === "readings" ? value : null;

let returnScroll: { readonly href: string; readonly top: number } | null = null;

export function rememberListScroll(top: number) {
  const url = page.shallow?.url ?? page.url;
  returnScroll = { href: `${url.pathname}${url.search}`, top };
}

export function takeListScroll(): number | null {
  const url = page.shallow?.url ?? page.url;
  const saved = returnScroll;
  returnScroll = null;
  return saved !== null && saved.href === `${url.pathname}${url.search}` ? saved.top : null;
}

export function useWorkbookList() {
  const current = $derived(parseList((page.shallow?.url ?? page.url).searchParams.get("list")));
  return {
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
