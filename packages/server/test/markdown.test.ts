import { describe, expect, it } from "vitest";

import {
  footnoteDefinitions,
  footnoteNotes,
  injectAnchors,
  markdownParagraphs,
  openingSentence,
  withoutFootnoteDefinitions,
} from "../src/platform/markdown.ts";

const article = [
  "# Revolt",
  "",
  "The strikes of 1896 in St. Petersburg drew 30,000 workers[^1]. Later ones grew[^2].",
  "",
  "## The rear",
  "",
  "Banditry spread behind the lines[^2][^3].",
  "",
  "---",
  "",
  '[^1]: [Source A (1896)](raw/docs/a.md#^p3) — "quote one"',
  '[^2]: [Source B](raw/docs/b.md) — "quote two"',
  '[^3]: [Source C](raw/docs/c.md#^p9) — "quote three"',
  "",
].join("\n");

describe("article footnotes and openings", () => {
  it("indexes an article's paragraphs without its footnote list", () => {
    expect(markdownParagraphs(withoutFootnoteDefinitions(article)).map((p) => p.body)).toEqual([
      "The strikes of 1896 in St. Petersburg drew 30,000 workers[^1]. Later ones grew[^2].",
      "Banditry spread behind the lines[^2][^3].",
    ]);
  });

  it("numbers the blocks Markdown sees and never writes a marker where it would break one", () => {
    const source = [
      "# Title",
      "Intro.",
      "| a |",
      "| - |",
      "| 1 |",
      "",
      "```py",
      "def f():",
      "",
      "    return 1",
      "```",
      "",
      "- one",
      "",
      "- two",
      "",
      "---",
    ].join("\n");
    const marked = injectAnchors(source);
    expect(marked).toBe(
      [
        "# Title",
        "Intro. ^p0",
        "| a |\n| - |\n| 1 |\n\n^p1",
        "```py\ndef f():\n\n    return 1\n```\n\n^p2",
        "- one ^p3",
        "- two ^p4",
        "---\n\n^p5",
      ].join("\n\n") + "\n",
    );
    expect(injectAnchors(marked)).toBe(marked);
    expect(
      markdownParagraphs(marked).map((p) => [p.index, p.heading, p.body.split("\n")[0]]),
    ).toEqual([
      [0, "Title", "Intro."],
      [1, "Title", "| a |"],
      [2, "Title", "```py"],
      [3, "Title", "- one"],
      [4, "Title", "- two"],
      [5, "Title", "---"],
    ]);
  });

  it("reads a stray tag as text, so it cannot swallow the paragraphs after it", () => {
    const source = "Before.\n\n<? stray\n\nSecond.\n\nThird ?> tail.\n\n| a |\n| - |\n";
    expect(markdownParagraphs(source).map((p) => p.body)).toEqual([
      "Before.",
      "<? stray",
      "Second.",
      "Third ?> tail.",
      "| a |\n| - |",
    ]);
  });

  it("attaches the definitions a passage cites, once each, in the order it cites them", () => {
    const definitions = footnoteDefinitions(article);
    expect(footnoteNotes("Banditry spread behind the lines[^2][^3]. Again[^2].", definitions)).toBe(
      [
        '[^2]: [Source B](raw/docs/b.md) — "quote two"',
        '[^3]: [Source C](raw/docs/c.md#^p9) — "quote three"',
      ].join("\n"),
    );
    expect(footnoteNotes("No markers here.", definitions)).toBe("");
  });

  it("takes the first prose sentence, without markers, links or abbreviation cuts", () => {
    expect(openingSentence(article)).toBe(
      "The strikes of 1896 in St. Petersburg drew 30,000 workers.",
    );
  });
});
