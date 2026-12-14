const MIN_WORDS = 6;

const words = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/\u00ad\s*/gu, "")
    .replace(/\[\^\d+\]|\^p\d+\b/g, " ")
    .replace(/[‘’]/g, "'")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];

const FRAGMENT_START = /^[\p{L}\p{N}']+/u;
const FRAGMENT_END = /[\p{L}\p{N}']+$/u;

const quotationFound = (corpus: string, quotation: string) => {
  const parts = quotation.split(/(\.\.\.|…|\[[^[\]]*\])/);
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

const quotationCorpus = (texts: readonly string[]) =>
  ` ${texts.map((text) => words(text).join(" ")).join(" | ")} `;

export const quotationCounts = (answer: string, texts: readonly string[]) => {
  let corpus: string | undefined;
  let checked = 0;
  let unverified = 0;
  for (const match of answer.matchAll(/“[^”]*”|"[^"]*"/gu)) {
    const quotation = match[0].slice(1, -1);
    if (words(quotation).length < MIN_WORDS) continue;
    corpus ??= quotationCorpus(texts);
    checked += 1;
    if (!quotationFound(corpus, quotation)) unverified += 1;
  }
  return { checked, unverified };
};
