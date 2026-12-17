export function readingPosition(pane: HTMLElement) {
  const top = pane.scrollTop;
  if (top <= 0) return { top: 0 };
  const bounds = pane.getBoundingClientRect();
  for (const block of pane.querySelectorAll<HTMLElement>(
    "[data-block-offset]:not([data-btw-id] *)",
  )) {
    const rect = block.getBoundingClientRect();
    if (rect.top >= bounds.bottom) break;
    if (rect.bottom > bounds.top) {
      return { top, offset: block.dataset.blockOffset, inset: rect.top - bounds.top };
    }
  }
  return { top };
}

export function restoreReadingPosition(
  pane: HTMLElement,
  saved: ReturnType<typeof readingPosition>,
) {
  const article = pane.querySelector("article");
  if (!article || !saved.offset) {
    pane.scrollTop = saved.top;
    return;
  }
  const selector = `[data-block-offset="${CSS.escape(saved.offset)}"]:not([data-btw-id] *)`;
  let last = pane.scrollTop;
  const align = () => {
    if (pane.scrollTop !== last) return stop();
    const block = article.querySelector(selector);
    pane.scrollTop = block
      ? last + block.getBoundingClientRect().top - pane.getBoundingClientRect().top - saved.inset
      : saved.top;
    last = pane.scrollTop;
  };
  const observer = new ResizeObserver(align);
  const controller = new AbortController();
  const options = { signal: controller.signal };
  function stop() {
    observer.disconnect();
    controller.abort();
  }
  align();
  observer.observe(article);
  pane.addEventListener(
    "scroll",
    () => {
      if (pane.scrollTop !== last) stop();
    },
    options,
  );
  pane.addEventListener("pointerdown", stop, options);
  pane.addEventListener("keydown", stop, options);
  return stop;
}

export function passageMark(threadId: string, root: ParentNode = document): HTMLElement | null {
  const selector = `mark[data-thread-id="${CSS.escape(threadId)}"]`;
  return (
    root.querySelector<HTMLElement>(`${selector}[role="button"]`) ??
    root.querySelector<HTMLElement>(selector)
  );
}

export function revealPassage(element: HTMLElement): void {
  element.scrollIntoView({ block: "center" });
  if (!element.hasAttribute("tabindex")) element.tabIndex = -1;
  element.focus({ preventScroll: true });
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  element.animate(
    {
      outlineColor: [getComputedStyle(element).getPropertyValue("--gold"), "transparent"],
      outlineStyle: ["solid", "solid"],
      outlineWidth: ["2px", "2px"],
      outlineOffset: ["3px", "3px"],
    },
    { duration: 1800, easing: "ease-out" },
  );
}

export function arriveAt(hash: string): void {
  document.querySelector("[data-arrived]")?.removeAttribute("data-arrived");
  const target = document.getElementById(decodeURIComponent(hash.slice(1)));
  const block = target?.matches("span:empty") ? target.parentElement : target;
  if (!block) return;
  const { top, bottom } = block.getBoundingClientRect();
  if (top < Number.parseFloat(getComputedStyle(block).scrollMarginTop) || bottom > innerHeight)
    block.scrollIntoView({ block: "start" });
  block.setAttribute("data-arrived", "");
}

export async function copyPassageLink(href: string): Promise<void> {
  await navigator.clipboard.writeText(new URL(href, location.href).href);
}
