import { Effect } from "effect";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import { citationsOf, citedPassage } from "@great-minds/domain";

import type { Citation } from "#lib/citations.ts";
import AnswerBlock from "./answer-block.svelte";

vi.mock("#lib/api/doc.ts", () => ({
  fetchChunks: (_vaultId: string, path: string, start: number) =>
    Effect.succeed([
      { path, chunk_index: start, heading: "", body: "The cited passage.", content_hash: "h" },
    ]),
}));

it("on a phone, a citation opens a card with the cited passage and each answer lists its sources", async () => {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const opened: Citation[] = [];
  const text =
    'Lenin wrote [to Martov](raw/docs/abcdef123456.md) ([§5](raw/docs/abcdef123456.md#^p4), [§11](raw/docs/abcdef123456.md#^p10)) and [the article](wiki/rsdlp.md). A claim [Letter](raw/docs/abcdef123456.md "citation") ([§5](raw/docs/abcdef123456.md#^p4), [§11](raw/docs/abcdef123456.md#^p10)).';
  const onLinkClick = vi.fn();
  const target = document.createElement("div");
  target.dataset.readingPane = "";
  document.body.append(target);
  const component = mount(AnswerBlock, {
    target,
    props: {
      text,
      citations: citationsOf(text),
      exchangeId: "00000000-0000-4000-8000-000000000001" as never,
      btws: [],
      streaming: false,
      onLinkClick,
      lookup: (path: string) =>
        path.startsWith("wiki/")
          ? { path, title: "RSDLP", author: null, precis: "A party founded in 1898." }
          : { path, author: "V. I. Lenin", title: null, precis: "Not the cited passage." },
      onCitation: (citation: Citation) => opened.push(citation),
      citationVault: "00000000-0000-4000-8000-0000000000aa" as never,
    },
  });
  flushSync();
  const refs = [...target.querySelectorAll<HTMLButtonElement>("[data-citation-ref]")];
  expect(refs.map((ref) => ref.textContent)).toEqual(["1", "2", "1"]);
  expect(target.querySelector("p")?.textContent).toContain("A claim1.");
  expect(target.querySelector("summary")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
    "2 sources",
  );

  const links = target.querySelectorAll<HTMLAnchorElement>('a[data-citation="1"]');
  expect([...links].map((link) => citedPassage(link.getAttribute("href")!))).toEqual([null, 4, 10]);
  links[1]!.click();
  await vi.waitFor(() =>
    expect(target.querySelector("[data-citation-card]")?.textContent).toContain(
      "The cited passage.",
    ),
  );
  const source = target.querySelector("[data-citation-card]")?.textContent;
  expect(source).toContain("V. I. Lenin");
  expect(source).toContain("Untitled source");
  expect(source).toContain("§5");
  expect(source).not.toContain("Not the cited passage.");
  links[2]!.click();
  await vi.waitFor(() =>
    expect(target.querySelector("[data-citation-card]")?.textContent).toContain("§11"),
  );
  const clickAction = (label: string) =>
    Array.from(target.querySelectorAll<HTMLButtonElement>("[data-citation-card] button"))
      .find((button) => button.textContent?.trim() === label)!
      .click();
  clickAction("Open source");
  flushSync();
  expect(citedPassage(opened[0]!.href)).toBe(10);
  expect(onLinkClick).not.toHaveBeenCalled();
  refs[1]?.click();
  flushSync();
  const card = target.querySelector("[data-citation-card]");
  expect(card?.textContent).toContain("A Great Minds synthesis");
  expect(card?.textContent).toContain("A party founded in 1898.");
  clickAction("Open article");
  flushSync();
  expect(opened.map((citation) => citation.path)).toEqual([
    "raw/docs/abcdef123456.md",
    "wiki/rsdlp.md",
  ]);
  expect(target.querySelector("[data-citation-card]")).toBeNull();
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 390, 750));
  vi.spyOn(refs[2]!, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 730, 10, 14));
  target.scrollTop = 331;
  refs[2]!.click();
  flushSync();
  const preview = target.querySelector("[data-citation-card]")!;
  expect(preview.textContent).toContain("Letter");
  expect(target.scrollTop).toBe(331);
  expect(preview.querySelector('[aria-pressed="true"]')?.textContent).toBe("§5");
  clickAction("§11");
  flushSync();
  expect(preview.querySelector('[aria-pressed="true"]')?.textContent).toBe("§11");
  clickAction("Open source");
  expect(citedPassage(opened[2]!.href)).toBe(10);
  expect(target.scrollTop).toBe(331);

  unmount(component);
  target.remove();
  vi.unstubAllGlobals();
});
