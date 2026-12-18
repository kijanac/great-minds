import { describe, expect, it } from "vitest";

import {
  type CitationRegistry,
  citationTargets,
  documentHandle,
  emptyRegistry,
  passageHandle,
  passageHeading,
} from "../src/conversations/research/citations.ts";
import { CitationRenderer, unavailable } from "../src/conversations/research/citation-renderer.ts";

const rendererFor = ({ documents }: CitationRegistry) => {
  const rows = documents.flatMap(({ path, passages }) =>
    passages.map((index) => ({ path, index })),
  );
  return new CitationRenderer(citationTargets(documents, rows));
};

const renderCitations = (registry: CitationRegistry, input: string) => {
  const renderer = rendererFor(registry);
  const text = renderer.push(input) + renderer.end();
  return { text, repaired: renderer.repaired, rejected: renderer.rejected };
};

const registry = () => {
  const r = emptyRegistry();
  const p19 = passageHandle(r, "raw/docs/imperialism.md", 19, "Imperialism, the Highest Stage");
  const p4 = passageHandle(r, "raw/docs/balkans.md", 4, "Behind U.S. policy in the Balkans");
  const doc = documentHandle(r, "wiki/monopoly.md", "Imperialism as Monopoly Capitalism");
  return { r, p19, p4, doc };
};

describe("citation handles", () => {
  it("are derived from the path, so every reply gives a passage the same handle", () => {
    const a = emptyRegistry();
    const b = emptyRegistry();
    passageHandle(b, "raw/other.md", 1, "Other");
    expect(passageHandle(a, "raw/docs/x.md", 7, "X")).toBe(
      passageHandle(b, "raw/docs/x.md", 7, "X"),
    );
    expect(passageHandle(a, "raw/docs/x.md", 7, "X")).toMatch(/^P[0-9a-z]{4}\.7$/);
    expect(documentHandle(a, "raw/docs/x.md", "X")).toBe(
      passageHandle(a, "raw/docs/x.md", 7, "X").split(".")[0],
    );
  });

  it("head a passage with its handle, and leave the document-details entry uncitable", () => {
    const r = emptyRegistry();
    expect(passageHeading(r, "raw/a.md", 3, "A")).toMatch(
      /^P[0-9a-z]{4}\.3 · raw\/a\.md, passage 3$/,
    );
    expect(passageHeading(r, "raw/a.md", -1, "A")).toBe("raw/a.md (document details)");
  });

  it("groups one book’s passages, but never invents an anchor", () => {
    const r = emptyRegistry();
    const doc = documentHandle(r, "raw/book.md", "Book", [4, 10]);
    const expected = "[Book](raw/book.md) ([§5](raw/book.md#^p4), [§11](raw/book.md#^p10))";
    expect(renderCitations(r, `[${doc}.4, ${doc}.10]`).text).toBe(
      expected.replace("book.md)", 'book.md "citation")'),
    );
    expect(renderCitations(r, "[Book](raw/book.md#^p4,^p10)")).toEqual({
      text: expected,
      repaired: 1,
      rejected: 0,
    });
    expect(
      renderCitations(r, `[a](${doc}.9) [b](raw/book.md#^p4, ^p9) [c](raw/book.md#^p4-10)`),
    ).toEqual({ text: "a b c", repaired: 0, rejected: 3 });
  });
});

describe("CitationRenderer", () => {
  it("writes a bare passage handle as a link labelled with the title", () => {
    const { r, p19 } = registry();
    expect(renderCitations(r, `Monopoly comes first [${p19}].`).text).toBe(
      'Monopoly comes first [Imperialism, the Highest Stage](raw/docs/imperialism.md#^p19 "citation").',
    );
  });

  it("round-trips an earlier answer's citations without trusting its labels or targets", () => {
    const r = emptyRegistry();
    const doc = documentHandle(r, "raw/role.md", "The Role of Force in History", [4, 10]);
    const answer = renderCitations(r, `“Russia” [${doc}.4]. [${doc}] [${doc}.4, ${doc}.10]`).text;
    const stream = rendererFor(r);
    expect([...answer].map((c) => stream.push(c)).join("") + stream.end()).toBe(answer);
    expect(stream.rejected).toBe(0);
    expect(stream.repaired).toBe(0);
    expect(renderCitations(r, '[Old](raw/role.md#^p4 "citation")').text).toBe(
      '[The Role of Force in History](raw/role.md#^p4 "citation")',
    );
    expect(renderCitations(r, '[Old](raw/role.md#^p8 "citation")')).toEqual({
      text: unavailable,
      repaired: 0,
      rejected: 1,
    });
    expect(renderCitations(emptyRegistry(), answer).text).not.toContain("raw/");
  });

  it("keeps the model's own words for a fluent link", () => {
    const { r, p4 } = registry();
    expect(renderCitations(r, `as [Marcy argued](${p4}) in 1999`).text).toBe(
      "as [Marcy argued](raw/docs/balkans.md#^p4) in 1999",
    );
  });

  it("writes a link whose label is only a handle as the bare form, so no handle shows as text", () => {
    const { r, p19, p4 } = registry();
    expect(renderCitations(r, `as he put it [${p4}](${p19}).`).text).toBe(
      'as he put it [Behind U.S. policy in the Balkans](raw/docs/balkans.md#^p4 "citation").',
    );
  });

  it("writes a document handle without an anchor, and a list of handles", () => {
    const { r, p19, doc } = registry();
    expect(renderCitations(r, `[${doc}, ${p19}]`).text).toBe(
      '[Imperialism as Monopoly Capitalism](wiki/monopoly.md "citation"), [Imperialism, the Highest Stage](raw/docs/imperialism.md#^p19 "citation")',
    );
  });

  it("marks an unknown handle and reports it", () => {
    const { r } = registry();
    expect(renderCitations(r, "A claim [Pzzzz.9]. A [phrase](Pzzzz.2) here.")).toEqual({
      text: `A claim ${unavailable}. A phrase here.`,
      repaired: 0,
      rejected: 2,
    });
  });

  it("leaves web links, code, footnotes and plain brackets untouched", () => {
    const { r } = registry();
    const text =
      "See `[example](raw/sample.md#^p3)`, a note[^1], an [aside] and [P] or [Pzz] or [sic] or [x](https://example.com).";
    expect(renderCitations(r, text)).toEqual({ text, repaired: 0, rejected: 0 });
  });

  it("gives the same output however the stream is split", () => {
    const { r, p19, p4 } = registry();
    const answer = `Lenin [${p19}] and [Marcy's reading](${p4}); see [${p4}](${p4}). Done [aside](raw/x.md) [`;
    const whole = renderCitations(r, answer).text;
    for (let size = 1; size <= 7; size++) {
      const renderer = rendererFor(r);
      let out = "";
      for (let at = 0; at < answer.length; at += size)
        out += renderer.push(answer.slice(at, at + size));
      out += renderer.end();
      expect(out, `chunk size ${size}`).toBe(whole);
    }
  });

  it("releases text held for a citation that never closes", () => {
    const { r } = registry();
    const renderer = rendererFor(r);
    const long = `[${"x".repeat(700)}`;
    expect(renderer.push(long) + renderer.end()).toBe(long);
  });

  it("escapes brackets in a title", () => {
    const r = emptyRegistry();
    const handle = passageHandle(r, "raw/a.md", 1, "Notes [draft]");
    expect(renderCitations(r, `[${handle}]`).text).toBe(
      '[Notes \\[draft\\]](raw/a.md#^p1 "citation")',
    );
  });
});
