// Checks quotations in a streamed answer against the text the reply was given: tool results,
// questions and earlier answers in its context. A quotation of at least MIN_WORDS words that
// isn't found is kept as written and marked, so the reader can see it wasn't verified.
//
// Ordinary quoting conventions are accepted: an ellipsis marks a cut, and every piece around it
// must be found; square brackets mark a change, and the bracketed text is not checked.

const MIN_WORDS = 6;
// Text held after an opening quotation mark is released unchecked past this length.
const HOLD_LIMIT = 2000;

export const unverifiedMark = " [quotation not found in the sources]";

// Quotations are compared as word sequences: case, punctuation, quote style, spacing, line-break
// hyphens, ^pN passage markers and [^N] footnote markers in the source are all ignored, so only a
// change of words counts as a misquotation.
const words = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\[\^\d+\]|\^p\d+\b/g, " ")
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

const wordCount = (text: string) => words(text).length;

// A bracketed change can sit inside a word ("[i]mperialism"); the part of that word outside the
// brackets is not checked either.
const FRAGMENT_START = /^[\p{L}\p{N}']+/u;
const FRAGMENT_END = /[\p{L}\p{N}']+$/u;

export const quotationFound = (corpus: string, quotation: string) => {
  const parts = quotation.split(/(\.\.\.|…|\[[^\]]*\])/);
  const pieces: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    let piece = parts[index] ?? "";
    if (parts[index - 1]?.startsWith("[")) piece = piece.replace(FRAGMENT_START, "");
    if (parts[index + 1]?.startsWith("[")) piece = piece.replace(FRAGMENT_END, "");
    const joined = words(piece).join(" ");
    if (joined.length > 0) pieces.push(joined);
  }
  return pieces.length > 0 && pieces.every((piece) => corpus.includes(` ${piece} `));
};

export const quotationCorpus = (texts: readonly string[]) =>
  ` ${texts.map((text) => words(text).join(" ")).join(" | ")} `;

const PAIRS: Readonly<Record<string, string>> = { "“": "”", '"': '"' };

export class QuotationChecker {
  private held = "";
  private closing = "";
  private readonly corpus: string;
  readonly unverified: string[] = [];
  checked = 0;

  constructor(corpus: string) {
    this.corpus = corpus;
  }

  push(text: string): string {
    let out = "";
    for (const char of text) {
      if (this.held.length === 0) {
        const closing = PAIRS[char];
        if (closing === undefined) out += char;
        else {
          this.held = char;
          this.closing = closing;
        }
        continue;
      }
      this.held += char;
      if (char === this.closing) out += this.settle();
      else if (this.held.length >= HOLD_LIMIT) out += this.release();
    }
    return out;
  }

  end(): string {
    return this.release();
  }

  private release() {
    const held = this.held;
    this.held = "";
    return held;
  }

  private settle() {
    const quoted = this.release();
    const inner = quoted.slice(1, -1);
    if (wordCount(inner) < MIN_WORDS) return quoted;
    this.checked += 1;
    if (quotationFound(this.corpus, inner)) return quoted;
    this.unverified.push(inner);
    return quoted + unverifiedMark;
  }
}
