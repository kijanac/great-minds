import { describe, expect, it } from "vitest";

import {
  QuotationChecker,
  quotationCorpus,
  quotationFound,
  unverifiedMark,
} from "../src/conversations/research/quotations.ts";

const source = quotationCorpus([
  "### Pab12.19 · raw/docs/imperialism.md, passage 19\nImperialism is the monopoly\nstage of capitalism. It grows by the export of capital, not of commodities. ^p19",
  "Lenin called the New Economic Policy “a very severe defeat and retreat” in 1921.",
]);

const check = (answer: string, chunk = answer.length) => {
  const checker = new QuotationChecker(source);
  let out = "";
  for (let at = 0; at < answer.length; at += chunk)
    out += checker.push(answer.slice(at, at + chunk));
  return { text: out + checker.end(), checker };
};

describe("quotationFound", () => {
  it("finds a quotation regardless of case, spacing, curly quotes and passage markers", () => {
    expect(quotationFound(source, "imperialism is the monopoly stage of capitalism")).toBe(true);
    expect(quotationFound(source, "It grows by the export of capital, not of commodities.")).toBe(
      true,
    );
  });

  it("accepts a cut marked by an ellipsis when every piece is found", () => {
    expect(quotationFound(source, "Imperialism is the monopoly stage … export of capital")).toBe(
      true,
    );
    expect(quotationFound(source, "Imperialism is the monopoly stage... export of labour")).toBe(
      false,
    );
  });

  it("does not check text in square brackets", () => {
    expect(quotationFound(source, "[i]mperialism is the monopoly stage of capitalism")).toBe(true);
  });

  it("ignores punctuation, inner quotation marks, footnote markers and line-break hyphens", () => {
    const corpus = quotationCorpus([
      'the realities of the situation proved "more convincingly than any number of arguments"[^156] that the Social- Democratic party',
    ]);
    expect(
      quotationFound(
        corpus,
        "the realities of the situation proved, more convincingly than any number of arguments, that the Social-Democratic party",
      ),
    ).toBe(true);
  });

  it("rejects an altered or invented quotation", () => {
    expect(quotationFound(source, "imperialism is the final stage of capitalism")).toBe(false);
    expect(quotationFound(source, "the dictatorship of the proletariat")).toBe(false);
  });
});

describe("QuotationChecker", () => {
  it("passes a verified quotation and marks an unverified one, keeping the words", () => {
    const answer =
      "He wrote “imperialism is the monopoly stage of capitalism” and also “imperialism is the final stage of capitalism”.";
    const { text, checker } = check(answer);
    expect(text).toBe(
      `He wrote “imperialism is the monopoly stage of capitalism” and also “imperialism is the final stage of capitalism”${unverifiedMark}.`,
    );
    expect(checker.checked).toBe(2);
    expect(checker.unverified).toEqual(["imperialism is the final stage of capitalism"]);
  });

  it("checks straight quotation marks too, and leaves short quoted phrases alone", () => {
    const { text, checker } = check(
      'a "very severe defeat and retreat" and a "new stage" and "the export of capital, not of commodities"',
    );
    expect(text).toBe(
      'a "very severe defeat and retreat" and a "new stage" and "the export of capital, not of commodities"',
    );
    expect(checker.checked).toBe(1);
  });

  it("gives the same output however the stream is split", () => {
    const answer =
      "First “imperialism is the monopoly stage of capitalism”, then “imperialism is the final stage of capitalism” and done.";
    const whole = check(answer).text;
    for (let chunk = 1; chunk <= 9; chunk++) expect(check(answer, chunk).text).toBe(whole);
  });

  it("releases an unclosed quotation unchanged at the end", () => {
    expect(check("He said “and then nothing closes").text).toBe("He said “and then nothing closes");
  });
});
