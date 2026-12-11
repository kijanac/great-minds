import { Effect } from "effect";
import { flushSync, mount, unmount } from "svelte";
import { expect, it, vi } from "vitest";

import { citationsOf } from "@great-minds/domain";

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
  const onLinkClick = vi.fn();
  const target = document.createElement("div");
  document.body.append(target);
  const component = mount(AnswerBlock, {
    target,
    props: {
      text: "Lenin wrote [to Martov](raw/docs/a.md#^p4) and [the article](wiki/rsdlp.md).",
      citations: citationsOf(
        "Lenin wrote [to Martov](raw/docs/a.md#^p4) and [the article](wiki/rsdlp.md).",
      ),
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
  expect(refs.map((ref) => ref.textContent)).toEqual(["1", "2"]);
  expect(target.querySelector("summary")?.textContent?.replace(/\s+/g, " ").trim()).toBe(
    "2 sources",
  );

  target.querySelector<HTMLAnchorElement>('a[data-citation="1"]')?.click();
  await vi.waitFor(() =>
    expect(
      target.querySelector("[data-citation-card]")?.textContent?.replace(/\s+/g, " ").trim(),
    ).toBe("1docs/a The cited passage. source · §5 open"),
  );
  expect(onLinkClick).not.toHaveBeenCalled();
  refs[1]?.click();
  flushSync();
  const card = target.querySelector("[data-citation-card]");
  expect(card?.textContent?.replace(/\s+/g, " ").trim()).toBe("2Rsdlp article open");
  card?.querySelector("button")?.click();
  flushSync();
  expect(opened.map((citation) => citation.path)).toEqual(["wiki/rsdlp.md"]);
  expect(target.querySelector("[data-citation-card]")).toBeNull();

  unmount(component);
  target.remove();
  vi.unstubAllGlobals();
});
