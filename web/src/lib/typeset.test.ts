import { describe, expect, it } from "vitest";

import { parseMarkdown } from "#lib/markdown.ts";
import { hastText, type HastNode } from "#lib/markdown-plugins.ts";
import { setParagraph } from "#lib/typeset.ts";

const paragraph = (source: string) => parseMarkdown(source).children![0]!;
const measure = (text: string) => text.length * 9;

describe("reader typesetting", () => {
  it("keeps the original words, whitespace and inline nodes through discretionary breaks", () => {
    const node = paragraph(
      "The quick\n  rabbit *justification* and [word-marked!](wiki/word.md) And some stuff.",
    );
    const layout = setParagraph(node, 105, measure, "11px")!;
    const text = [...layout.values()].flat();
    expect(text.some((piece) => piece.end === "hyphen")).toBe(true);
    expect(text.map((piece) => piece.text).join("")).toBe(hastText(node));
    for (const [child, pieces] of layout) {
      expect(pieces.map((piece) => piece.text).join("")).toBe(child.value);
    }
  });

  it("measures emphasized and superscript text without flattening links or marks", () => {
    const node = paragraph(
      "A **strong** argument with an *important* detail and [evidence](wiki/doc.md).",
    );
    const number: HastNode = { type: "text", value: "2" };
    node.children!.push({ type: "element", tagName: "sup", children: [number] });
    const faces = new Set<string>();
    const layout = setParagraph(
      node,
      180,
      (text, face = "") => {
        faces.add(face);
        return measure(text);
      },
      "11px",
    );
    expect(layout?.get(number)?.[0]?.text).toBe("2");
    expect(faces).toEqual(new Set(["", "bold ", "italic ", "11px"]));
  });

  it.each([
    "A short line.",
    "A long sentence with `code` that should still wrap normally.",
    "A sentence with a hard break.  \nAnd a new line.",
    "Mixed text and 汉字 that require different line breaking.",
    "A bidirectional paragraph with עברית in it.",
    `A ${"1".repeat(60)} here`,
  ])("leaves %s to the browser", (source) => {
    expect(setParagraph(paragraph(source), 180, measure, "11px")).toBeNull();
  });
});
