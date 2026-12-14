import { describe, expect, it } from "vitest";

import { quotationCounts } from "../src/conversations/research/quotations.ts";

const texts = [
  "Imperialism is the monopoly\nstage of capitalism. ^p19 It grows by the export of capital.",
  'Discipline is voluntarily assumed by members and based on "conviction, understanding, and dedi\u00ad\ncation"[^156].',
];

describe("quotationCounts", () => {
  it("counts long quotations and separates wording changes from marked cuts and edits", () => {
    const answer = [
      '"a short phrase"',
      '"[i]mperialism is the monopoly stage … export of capital"',
      "“Imperialism is the final stage of capitalism”",
      "“Imperialism is the monopoly stage... export of labour”",
    ].join(" ");
    expect(quotationCounts(answer, texts)).toEqual({ checked: 3, unverified: 2 });
  });

  it("matches across passage markers, punctuation and discretionary hyphenation", () => {
    const answer =
      '“the monopoly stage of capitalism, it grows by the export of capital” and "voluntarily assumed... based on conviction, understanding and dedication"';
    expect(quotationCounts(answer, texts)).toEqual({ checked: 2, unverified: 0 });
  });
});
