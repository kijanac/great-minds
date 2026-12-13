import { createHash } from "node:crypto";

import { passageId } from "@great-minds/domain";
import { Schema } from "effect";

// Documents and quotations the model can cite in this reply. The model cites by handle; the server
// writes every link, label and quotation, so an answer can't carry a malformed link, a passage
// code as a label, or a misquotation.
//
// Handles are derived from the document's path (and the passage number, and the quoted words), not
// counted, so the same passage has the same handle in every reply of a conversation: a handle an
// earlier reply showed can never resolve to a different passage.
//   P3k9a      a whole document
//   P3k9a.19   passage 19 of it (the ^p19 anchor)
//   Q7m2cx     a registered quotation

export const CitedDocument = Schema.Struct({
  prefix: Schema.String,
  path: Schema.String,
  title: Schema.String,
});
export type CitedDocument = typeof CitedDocument.Type;

export const CitedQuote = Schema.Struct({
  handle: Schema.String,
  path: Schema.String,
  passage: Schema.Int,
  text: Schema.String,
});
export type CitedQuote = typeof CitedQuote.Type;

export const CitationRegistry = Schema.Struct({
  documents: Schema.mutable(Schema.Array(CitedDocument)),
  quotes: Schema.mutable(Schema.Array(CitedQuote)),
});
export type CitationRegistry = typeof CitationRegistry.Type;

export const emptyRegistry = (): CitationRegistry => ({ documents: [], quotes: [] });

const digest = (text: string, length: number) =>
  BigInt(`0x${createHash("sha256").update(text).digest("hex").slice(0, 24)}`)
    .toString(36)
    .padStart(length, "0")
    .slice(0, length);

const documentOf = (registry: CitationRegistry, path: string, title: string) => {
  const existing = registry.documents.find((entry) => entry.path === path);
  if (existing !== undefined) return existing;
  let length = 4;
  while (registry.documents.some((entry) => entry.prefix === digest(path, length))) length += 1;
  const document = { prefix: digest(path, length), path, title };
  registry.documents.push(document);
  return document;
};

// Paths whose handles appear in earlier tool results, so a follow-up can cite what an earlier
// reply showed.
export const shownPaths = (content: string) => [
  ...new Set([
    ...[...content.matchAll(/^### P[0-9a-z]{4,}\.\d+ · (\S+), passage \d+/gm)].map((m) => m[1]!),
    ...[...content.matchAll(/^# (\S+) \[[^\]]*\]\nCite this document as P[0-9a-z]{4,}/gm)].map(
      (m) => m[1]!,
    ),
  ]),
];

export const documentHandle = (registry: CitationRegistry, path: string, title: string) =>
  `P${documentOf(registry, path, title).prefix}`;

export const passageHandle = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  title: string,
) => `P${documentOf(registry, path, title).prefix}.${passage}`;

export const registerQuote = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  text: string,
) => {
  const handle = `Q${digest(`${path}#${passage}\n${text}`, 5)}`;
  if (!registry.quotes.some((entry) => entry.handle === handle))
    registry.quotes.push({ handle, path, passage, text });
  return handle;
};

const PASSAGE_HANDLE = /^P([0-9a-z]{4,})(?:\.(\d+))?$/;

export type PassageRef = {
  readonly path: string;
  readonly title: string;
  readonly passage: number | null;
};

export const lookupPassage = (registry: CitationRegistry, handle: string): PassageRef | null => {
  const match = PASSAGE_HANDLE.exec(handle);
  if (match === null) return null;
  const document = registry.documents.find((entry) => entry.prefix === match[1]);
  if (document === undefined) return null;
  return {
    path: document.path,
    title: document.title,
    passage: match[2] === undefined ? null : Number(match[2]),
  };
};

// The heading a research tool shows above a passage. The metadata entry (passage -1) describes the
// document and is not citable.
export const passageHeading = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  title: string,
) =>
  passage < 0
    ? `${path} (document details)`
    : `${passageHandle(registry, path, passage, title)} · ${path}, passage ${passage}`;

// The line the quote tool returns for a registered quotation; prior replies' tool results are
// read back with quoteLines to restore quotations a follow-up may cite.
export const quoteLine = (handle: string, passage: string, text: string) =>
  `${handle} (${passage}): “${text}”`;

export const quoteLines = (content: string) =>
  [...content.matchAll(/^(Q[0-9a-z]{5,}) \((P[0-9a-z]{4,}\.\d+)\): “(.*)”$/gm)].map((match) => ({
    handle: match[1]!,
    passage: match[2]!,
    text: match[3]!,
  }));

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

export type QuoteMatch =
  | { readonly kind: "found"; readonly text: string }
  | { readonly kind: "missing"; readonly reason: string };

// The span of `body` from `start` through the first `end` after it, compared exactly after
// collapsing whitespace. No fuzzy matching: a miss is reported, not repaired.
export const findQuote = (body: string, start: string, end: string): QuoteMatch => {
  const text = collapse(body);
  const from = collapse(start);
  const to = collapse(end);
  if (from.length === 0 || to.length === 0)
    return { kind: "missing", reason: "start and end must each contain words from the passage" };
  const at = text.indexOf(from);
  if (at < 0) return { kind: "missing", reason: `"${from}" does not occur in this passage` };
  const after = text.indexOf(to, at + from.length);
  // A one-phrase quotation: end lies within (or equals) start.
  const close = after >= 0 ? after : from.includes(to) ? at + from.indexOf(to) : -1;
  if (close < 0)
    return { kind: "missing", reason: `"${to}" does not occur after "${from}" in this passage` };
  return { kind: "found", text: text.slice(at, Math.max(at + from.length, close + to.length)) };
};

const HANDLE = /^(?:P[0-9a-z]{4,}(?:\.\d+)?|Q[0-9a-z]{5,})$/;
const HANDLE_LIST =
  /^\s*(?:P[0-9a-z]{4,}(?:\.\d+)?|Q[0-9a-z]{5,})(?:\s*,\s*(?:P[0-9a-z]{4,}(?:\.\d+)?|Q[0-9a-z]{5,}))*\s*$/;
// Text that waits for the rest of a citation is released unchanged past this length.
const HOLD_LIMIT = 600;

const escapeLabel = (text: string) => text.replace(/[[\]\\]/g, (char) => `\\${char}`);
const quoted = (text: string) => `“${text.replace(/[“”]/g, '"')}”`;
const target = (ref: { readonly path: string; readonly passage: number | null }) =>
  ref.passage === null ? ref.path : `${ref.path}#${passageId(ref.passage)}`;

const targetOf = (registry: CitationRegistry, handle: string) => {
  if (handle.startsWith("Q")) {
    const quote = registry.quotes.find((entry) => entry.handle === handle);
    return quote === undefined ? undefined : target(quote);
  }
  const ref = lookupPassage(registry, handle);
  return ref === null ? undefined : target(ref);
};

const markdownOf = (registry: CitationRegistry, handle: string) => {
  if (handle.startsWith("Q")) {
    const quote = registry.quotes.find((entry) => entry.handle === handle);
    const title = registry.documents.find((entry) => entry.path === quote?.path)?.title;
    return quote === undefined || title === undefined
      ? undefined
      : `${quoted(quote.text)} ([${escapeLabel(title)}](${target(quote)}))`;
  }
  const ref = lookupPassage(registry, handle);
  return ref === null ? undefined : `[${escapeLabel(ref.title)}](${target(ref)})`;
};

export const unavailable = "[source unavailable]";

// Rewrites citations in a streamed answer. Text passes straight through except from a `[` until
// it is clear whether a citation follows: `[P3k9a.19]`, `[P3k9a.19, Q7m2cx]` and
// `[your words](P3k9a.19)` are written out; any other bracket (a model-written link, a footnote,
// plain brackets) is released unchanged.
export class CitationRenderer {
  private held = "";
  private readonly registry: CitationRegistry;
  readonly unknown: string[] = [];

  constructor(registry: CitationRegistry) {
    this.registry = registry;
  }

  push(text: string): string {
    let out = "";
    for (const char of text) {
      if (this.held.length === 0) {
        if (char === "[") this.held = char;
        else out += char;
        continue;
      }
      this.held += char;
      out += this.settle(false);
    }
    return out;
  }

  end(): string {
    return this.settle(true);
  }

  private settle(final: boolean): string {
    const held = this.held;
    if (held.length === 0) return "";
    const close = held.indexOf("]");
    if (close < 0) {
      if (!final && held.length < HOLD_LIMIT) return "";
      this.held = "";
      return held;
    }
    const inner = held.slice(1, close);
    const rest = held.slice(close + 1);
    if (rest.length === 0 && !final) return "";
    if (rest.startsWith("(")) {
      const end = rest.indexOf(")");
      if (end < 0) {
        if (!final && held.length < HOLD_LIMIT) return "";
        this.held = "";
        return held;
      }
      const handle = rest.slice(1, end).trim();
      const after = rest.slice(end + 1);
      this.held = "";
      const link = HANDLE.test(handle) ? this.link(inner, handle) : held.slice(0, close + end + 2);
      return link + this.continueWith(after, final);
    }
    this.held = "";
    const replaced = HANDLE_LIST.test(inner) ? this.list(inner) : held.slice(0, close + 1);
    return replaced + this.continueWith(rest, final);
  }

  private continueWith(text: string, final: boolean) {
    const out = this.push(text);
    return final ? out + this.settle(true) : out;
  }

  private link(text: string, handle: string) {
    const resolved = targetOf(this.registry, handle);
    if (resolved !== undefined) return `[${text}](${resolved})`;
    this.unknown.push(handle);
    return text;
  }

  private list(inner: string) {
    return inner
      .split(",")
      .map((part) => part.trim())
      .map((handle) => {
        const markdown = markdownOf(this.registry, handle);
        if (markdown !== undefined) return markdown;
        this.unknown.push(handle);
        return unavailable;
      })
      .join(", ");
  }
}

// Renders a complete answer in one pass, for text that is not streamed.
export const renderCitations = (registry: CitationRegistry, text: string) => {
  const renderer = new CitationRenderer(registry);
  return { text: renderer.push(text) + renderer.end(), unknown: renderer.unknown };
};
