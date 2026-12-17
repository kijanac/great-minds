import { onNavigate } from "$app/navigation";

export type MorphName = "conv-title" | "ask";

type Sources = Partial<Record<MorphName, Element | null>>;
type Targets = Partial<Record<MorphName, string>>;

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const setName = (element: Element | null | undefined, name: string) => {
  if (element instanceof HTMLElement) element.style.viewTransitionName = name;
};

const clearNames = () => {
  for (const element of document.querySelectorAll<HTMLElement>("[data-morph-named]")) {
    element.style.viewTransitionName = "";
    delete element.dataset.morphNamed;
  }
};

const mark = (element: Element | null | undefined, name: string) => {
  if (!(element instanceof HTMLElement)) return;
  setName(element, name);
  element.dataset.morphNamed = "";
};

export const morph = (sources: Sources, targets: Targets, update: () => Promise<unknown>) => {
  if (typeof document.startViewTransition !== "function" || reduced()) {
    void update();
    return;
  }
  const previous = new Set<Element>();
  for (const [name, element] of Object.entries(sources)) {
    if (!element) continue;
    previous.add(element);
    mark(element, name);
  }
  const transition = document.startViewTransition(async () => {
    clearNames();
    await update();
    for (const [name, selector] of Object.entries(targets)) {
      const target = [...document.querySelectorAll(selector)].find(
        (candidate) => !previous.has(candidate) && candidate.getClientRects().length > 0,
      );
      mark(target, name);
    }
  });
  void transition.finished.finally(clearNames);
};

const CONVERSATION = "/(app)/sessions/[id]";
const ASK = '[data-morph="ask"]';
const TITLE = '[data-morph="conv-title"]';
const rowTitle = (sessionId: string) => `[data-row-title="${CSS.escape(sessionId)}"]`;

const SECTIONS = new Set(["/(app)", "/(app)/library"]);

export function useConversationMorph() {
  onNavigate((navigation) => {
    if (typeof document.startViewTransition !== "function" || reduced()) return;
    const from = navigation.from?.route.id;
    const to = navigation.to?.route.id;
    if (from && to && from !== to && SECTIONS.has(from) && SECTIONS.has(to)) {
      return new Promise<void>((resolve) => {
        document.startViewTransition(async () => {
          resolve();
          await navigation.complete;
        });
      });
    }
    const opening = from === "/(app)" && to === CONVERSATION;
    const closing = from === CONVERSATION && to === "/(app)";
    if (!opening && !closing) return;
    const row = rowTitle((opening ? navigation.to : navigation.from)?.params?.id ?? "");
    const [title, target] = opening ? [row, TITLE] : [TITLE, row];
    return new Promise<void>((resolve) => {
      morph(
        { "conv-title": document.querySelector(title), ask: document.querySelector(ASK) },
        { "conv-title": target, ask: ASK },
        async () => {
          resolve();
          await navigation.complete;
        },
      );
    });
  });
}
