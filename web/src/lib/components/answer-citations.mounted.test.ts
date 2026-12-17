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
    expect(
      target.querySelector("[data-citation-card]")?.textContent?.replace(/\s+/g, " ").trim(),
    ).toBe("1Untitled source The cited passage. source · §5 open"),
  );
  links[2]!.click();
  await vi.waitFor(() =>
    expect(target.querySelector("[data-citation-card]")?.textContent).toContain("§11"),
  );
  target.querySelector<HTMLButtonElement>("[data-citation-card] button")?.click();
  flushSync();
  expect(citedPassage(opened[0]!.href)).toBe(10);
  expect(onLinkClick).not.toHaveBeenCalled();
  refs[1]?.click();
  flushSync();
  const card = target.querySelector("[data-citation-card]");
  expect(card?.textContent?.replace(/\s+/g, " ").trim()).toBe("2Rsdlp article open");
  card?.querySelector("button")?.click();
  flushSync();
  expect(opened.map((citation) => citation.path)).toEqual([
    "raw/docs/abcdef123456.md",
    "wiki/rsdlp.md",
  ]);
  expect(target.querySelector("[data-citation-card]")).toBeNull();
  refs[2]!.click();
  flushSync();
  const preview = target.querySelector("[data-citation-card]")!;
  expect(preview.textContent).toContain("Letter");
  const buttons = preview.querySelectorAll("button");
  expect([...buttons].map((button) => button.textContent?.trim())).toEqual(["§5", "§11", "open"]);
  buttons[1]!.click();
  flushSync();
  buttons[2]!.click();
  expect(citedPassage(opened[2]!.href)).toBe(10);

  unmount(component);
  target.remove();
  vi.unstubAllGlobals();
});
