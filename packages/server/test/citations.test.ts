import { describe, expect, it } from "vitest";

import {
  CitationRenderer,
  documentHandle,
  emptyRegistry,
  findQuote,
  passageHandle,
  passageHeading,
  quoteLine,
  quoteLines,
  registerQuote,
  renderCitations,
  shownPaths,
  unavailable,
} from "../src/conversations/research/citations.ts";

const registry = () => {
  const r = emptyRegistry();
  const p19 = passageHandle(r, "raw/docs/imperialism.md", 19, "Imperialism, the Highest Stage");
  const p4 = passageHandle(r, "raw/docs/balkans.md", 4, "Behind U.S. policy in the Balkans");
  const doc = documentHandle(r, "wiki/monopoly.md", "Imperialism as Monopoly Capitalism");
  const q = registerQuote(r, "raw/docs/imperialism.md", 19, "the monopoly stage of capitalism");
  return { r, p19, p4, doc, q };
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

  it("can be recovered from earlier tool results and quote lines", () => {
    const r = emptyRegistry();
    const heading = passageHeading(r, "raw/a.md", 3, "A");
    const doc = documentHandle(r, "raw/b.md", "B");
    const content = `### ${heading} — Intro\nbody\n\n# raw/b.md [Vault]\nCite this document as ${doc}; ...`;
    expect(shownPaths(content)).toEqual(["raw/a.md", "raw/b.md"]);
    const line = quoteLine("Qabcde", "Pabcd.3", "a quoted phrase");
    expect(quoteLines(`${line}\nPzzzz.1: no match — ...`)).toEqual([
      { handle: "Qabcde", passage: "Pabcd.3", text: "a quoted phrase" },
    ]);
  });
});

describe("findQuote", () => {
  const body =
    "Imperialism is the monopoly\nstage of capitalism. It  grows by the export of capital.";

  it("returns the exact span from the first words through the last words", () => {
    expect(findQuote(body, "the monopoly stage", "of capitalism.")).toEqual({
      kind: "found",
      text: "the monopoly stage of capitalism.",
    });
    expect(findQuote(body, "It grows", "capital.")).toEqual({
      kind: "found",
      text: "It grows by the export of capital.",
    });
  });

  it("accepts a one-phrase quotation where end lies inside start", () => {
    expect(findQuote(body, "the monopoly stage", "stage")).toEqual({
      kind: "found",
      text: "the monopoly stage",
    });
  });

  it("reports a miss instead of repairing it", () => {
    expect(findQuote(body, "the monopolist stage", "capitalism")).toMatchObject({
      kind: "missing",
    });
    expect(findQuote(body, "the monopoly stage", "socialism")).toMatchObject({ kind: "missing" });
    expect(findQuote(body, "export of capital", "monopoly")).toMatchObject({ kind: "missing" });
    expect(findQuote(body, "  ", "capital")).toMatchObject({ kind: "missing" });
  });
});

describe("CitationRenderer", () => {
  it("writes a bare passage handle as a link labelled with the title", () => {
    const { r, p19 } = registry();
    expect(renderCitations(r, `Monopoly comes first [${p19}].`)).toEqual({
      text: "Monopoly comes first [Imperialism, the Highest Stage](raw/docs/imperialism.md#^p19).",
      unknown: [],
    });
  });

  it("keeps the model's own words for a fluent link", () => {
    const { r, p4 } = registry();
    expect(renderCitations(r, `as [Marcy argued](${p4}) in 1999`).text).toBe(
      "as [Marcy argued](raw/docs/balkans.md#^p4) in 1999",
    );
  });

  it("writes a document handle without an anchor, and a list of handles", () => {
    const { r, p19, doc } = registry();
    expect(renderCitations(r, `[${doc}, ${p19}]`).text).toBe(
      "[Imperialism as Monopoly Capitalism](wiki/monopoly.md), [Imperialism, the Highest Stage](raw/docs/imperialism.md#^p19)",
    );
  });

  it("writes a quote handle as the exact words in quotation marks with their citation", () => {
    const { r, q } = registry();
    expect(renderCitations(r, `He called it [${q}].`).text).toBe(
      "He called it “the monopoly stage of capitalism” ([Imperialism, the Highest Stage](raw/docs/imperialism.md#^p19)).",
    );
  });

  it("marks an unknown handle and reports it", () => {
    const { r } = registry();
    expect(renderCitations(r, "A claim [Pzzzz.9].")).toEqual({
      text: `A claim ${unavailable}.`,
      unknown: ["Pzzzz.9"],
    });
    expect(renderCitations(r, "a [phrase](Qzzzzz) here")).toEqual({
      text: "a phrase here",
      unknown: ["Qzzzzz"],
    });
  });

  it("leaves model-written links, footnotes and plain brackets untouched", () => {
    const { r } = registry();
    const text =
      "See [State and Revolution](raw/docs/sr.md#^p3), a note[^1], an [aside] and [P] or [Pzz] or [x](https://example.com).";
    expect(renderCitations(r, text)).toEqual({ text, unknown: [] });
  });

  it("gives the same output however the stream is split", () => {
    const { r, p19, p4, q } = registry();
    const answer = `Lenin [${p19}] and [Marcy's reading](${p4}); in his words [${q}]. Done [aside](raw/x.md) [`;
    const whole = renderCitations(r, answer).text;
    for (let size = 1; size <= 7; size++) {
      const renderer = new CitationRenderer(r);
      let out = "";
      for (let at = 0; at < answer.length; at += size)
        out += renderer.push(answer.slice(at, at + size));
      out += renderer.end();
      expect(out, `chunk size ${size}`).toBe(whole);
    }
  });

  it("releases text held for a citation that never closes", () => {
    const { r } = registry();
    const renderer = new CitationRenderer(r);
    const long = `[${"x".repeat(700)}`;
    expect(renderer.push(long) + renderer.end()).toBe(long);
  });

  it("escapes brackets in a title", () => {
    const r = emptyRegistry();
    const handle = passageHandle(r, "raw/a.md", 1, "Notes [draft]");
    expect(renderCitations(r, `[${handle}]`).text).toBe("[Notes \\[draft\\]](raw/a.md#^p1)");
  });
});
