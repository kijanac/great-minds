import { createHash } from "node:crypto";

import { passageId } from "@great-minds/domain";
import { Schema } from "effect";

// Documents the model can cite in this reply. The model cites by handle; the server writes every
// link and label, so an answer can't carry a malformed link or a passage code as a label.
//
// Handles are derived from the document's path (and the passage number), not counted, so the same
// passage has the same handle in every reply of a conversation: a handle an earlier reply showed
// can never resolve to a different passage.
//   P3k9a      a whole document
//   P3k9a.19   passage 19 of it (the ^p19 anchor)

export const CitedDocument = Schema.Struct({
  prefix: Schema.String,
  path: Schema.String,
  title: Schema.String,
});
export type CitedDocument = typeof CitedDocument.Type;

export const CitationRegistry = Schema.Struct({
  documents: Schema.mutable(Schema.Array(CitedDocument)),
});
export type CitationRegistry = typeof CitationRegistry.Type;

export const emptyRegistry = (): CitationRegistry => ({ documents: [] });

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

export const documentHandle = (registry: CitationRegistry, path: string, title: string) =>
  `P${documentOf(registry, path, title).prefix}`;

export const passageHandle = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  title: string,
) => `P${documentOf(registry, path, title).prefix}.${passage}`;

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

const HANDLE = /^P[0-9a-z]{4,}(?:\.\d+)?$/;
const HANDLE_LIST = /^\s*P[0-9a-z]{4,}(?:\.\d+)?(?:\s*,\s*P[0-9a-z]{4,}(?:\.\d+)?)*\s*$/;
// Text that waits for the rest of a citation is released unchanged past this length.
const HOLD_LIMIT = 600;

const escapeLabel = (text: string) => text.replace(/[[\]\\]/g, (char) => `\\${char}`);
const target = (ref: PassageRef) =>
  ref.passage === null ? ref.path : `${ref.path}#${passageId(ref.passage)}`;

export const unavailable = "[source unavailable]";

// Rewrites citations in a streamed answer. Text passes straight through except from a `[` until
// it is clear whether a citation follows: `[P3k9a.19]`, `[P3k9a.19, P7c2d.4]` and
// `[your words](P3k9a.19)` are written out; any other bracket (a model-written link, a footnote,
// plain brackets) is released unchanged. A link whose label is itself only handles is written as
// the bare form, so a handle never shows as link text.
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
      const link = !HANDLE.test(handle)
        ? held.slice(0, close + end + 2)
        : HANDLE_LIST.test(inner)
          ? this.list(inner)
          : this.link(inner, handle);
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
    const ref = lookupPassage(this.registry, handle);
    if (ref !== null) return `[${text}](${target(ref)})`;
    this.unknown.push(handle);
    return text;
  }

  private list(inner: string) {
    return inner
      .split(",")
      .map((part) => part.trim())
      .map((handle) => {
        const ref = lookupPassage(this.registry, handle);
        if (ref !== null) return `[${escapeLabel(ref.title)}](${target(ref)})`;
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
