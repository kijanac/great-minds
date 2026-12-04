import { Schema } from "effect";

export const Passage = Schema.Struct({
  quote: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
  context: Schema.String.annotate({
    description: "The paragraph the quote was selected in; empty when it was not recorded",
  }),
  section: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))).annotate({
    description: "The document section (its ^pN index) holding the quote; null when it has none",
  }),
  occurrence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
    description: "Which match of the quote is meant, counted within the section or the whole text",
  }),
});
export type Passage = typeof Passage.Type;

const PASSAGE_ID = /^\^p(\d+)$/;
const PASSAGE_MARKER = /[ \t]*\^p(\d+)$/gm;

export const passageId = (index: number) => `^p${index}`;

export const passageOf = (id: unknown): number | null => {
  const match = typeof id === "string" ? PASSAGE_ID.exec(id) : null;
  return match === null ? null : Number(match[1]);
};

export const citedPassage = (href: string): number | null => {
  try {
    return passageOf(decodeURIComponent(href.split("#", 2)[1] ?? ""));
  } catch {
    return null;
  }
};

export const stripPassageMarkers = (text: string) => text.replace(PASSAGE_MARKER, "");

export const passageMarkers = (text: string) =>
  [...text.matchAll(PASSAGE_MARKER)].map((match) => ({
    at: match.index,
    length: match[0].length,
    passage: Number(match[1]),
  }));
