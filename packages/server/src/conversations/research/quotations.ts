// Checks quotations in a streamed answer against the text the reply was given: tool results,
// questions and earlier answers in its context. A quotation of at least MIN_WORDS words that
// isn't found is kept as written and marked, so the reader can see it wasn't verified.
//
// Ordinary quoting conventions are accepted: an ellipsis marks a cut, and every piece around it
// must be found; square brackets mark a change, and the bracketed text is not checked. Case and
// spacing are ignored, as are the ^pN passage markers in source text.

const MIN_WORDS = 6;
// Text held after an opening quotation mark is released unchecked past this length.
const HOLD_LIMIT = 2000;

export const unverifiedMark = " [quotation not found in the sources]";

const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[ \t]*\^p\d+(?=\s|$)/g, "")
    .replace(/[*_`]/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();

const wordCount = (text: string) => text.split(/\s+/).filter((word) => /\w/.test(word)).length;

export const quotationFound = (corpus: string, quotation: string) => {
  const pieces = quotation
    .split(/\.\.\.|…|\[[^\]]*\]/)
    .map((piece) => normalize(piece).replace(/^[\s.,;:!?'"()-]+|[\s.,;:!?'"()-]+$/g, ""))
    .filter((piece) => piece.length > 0);
  return pieces.length > 0 && pieces.every((piece) => corpus.includes(piece));
};

export const quotationCorpus = (texts: readonly string[]) => normalize(texts.join("\n\n"));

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
