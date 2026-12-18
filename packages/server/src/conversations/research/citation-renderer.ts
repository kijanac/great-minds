import { citationPath, passageId } from "@great-minds/domain";

import { documentTitle } from "../../platform/markdown.ts";
import type { CitationTargets, CitedDocument } from "./citations.ts";

const internal = /^(?:raw|wiki)\//;
const handle = /^P[0-9a-z]{4,}(?:\.\d+)?$/;
const holdLimit = 600;
export const unavailable = "[source unavailable]";

const handles = (text: string) => {
  const parts = text.split(",").map((part) => part.trim().replace(/\.0+(?=\d+$)/, "."));
  return parts.every((part) => handle.test(part)) ? parts : null;
};

const paths = (href: string) => {
  const path = citationPath(href);
  const hash = href.indexOf("#");
  if (hash < 0) return [path];
  try {
    const fragment = decodeURIComponent(href.slice(hash + 1));
    return fragment
      .split(/\s*,\s*#?/)
      .map((part) => `${path}#${part.replace(/^(?:chunk-|\^p)0*(\d+)$/, "^p$1")}`);
  } catch {
    return [];
  }
};

const titleOf = ({ title }: CitedDocument) => {
  const line = title.replace(/\s+/g, " ").trim();
  const plain = line.includes("<") ? documentTitle(`# ${line}`) : line;
  return (plain || "Untitled source").replace(/[[\]\\]/g, (char) => `\\${char}`);
};

const group = (doc: CitedDocument, indices: Set<number>, label?: string) => {
  const path = encodeURI(doc.path).replaceAll("(", "%28").replaceAll(")", "%29");
  const anchor = (index: number) => `${path}#${passageId(index)}`;
  const sections = [...indices];
  const href = sections.length === 1 ? anchor(sections[0]!) : path;
  const link =
    label === undefined
      ? `[${titleOf(doc)}](${href} "citation")`
      : label === ""
        ? `](${href})`
        : `[${label}](${href})`;
  if (sections.length <= 1) return link;
  const links = sections.map((i) => `[§${i + 1}](${anchor(i)})`);
  return `${link} (${links.join(", ")})`;
};

export class CitationRenderer {
  private held = "";
  private close = -1;
  private code = 0;
  private ticks = 0;
  private escaped = false;
  private readonly targets: CitationTargets;
  repaired = 0;
  rejected = 0;

  constructor(targets: CitationTargets) {
    this.targets = targets;
  }

  push(text: string) {
    let out = "";
    for (const char of text) {
      const escaped = this.escaped;
      this.escaped = !escaped && char === "\\";
      if (this.close >= 0 && this.close === this.held.length - 1 && char !== "(")
        out += this.flush();
      if (this.held && this.close < 0 && ((char === "[" && !escaped) || char === "\n"))
        out += this.flush();
      if (!this.held) {
        if (!escaped && (char === "`" || char === "~")) {
          this.ticks += char === "`" ? 1 : -1;
          out += char;
          continue;
        }
        if (this.ticks) {
          if (this.ticks === this.code) this.code = 0;
          else if (!this.code && (this.ticks > 0 || this.ticks <= -3)) this.code = this.ticks;
          this.ticks = 0;
        }
        if (this.code || escaped || (char !== "[" && char !== "]")) {
          out += char;
          continue;
        }
      }
      this.held += char;
      if (this.close < 0 && char === "]" && !escaped) this.close = this.held.length - 1;
      else if ((this.close >= 0 && char === ")") || this.held.length - this.close > holdLimit)
        out += this.flush();
    }
    return out;
  }

  end() {
    return this.flush();
  }

  private flush() {
    const raw = this.held;
    const close = this.close;
    this.held = "";
    this.close = -1;
    if (close < 0) return raw;
    const inner = raw.slice(1, close);
    const parsed = handles(inner);
    const bare = parsed?.some((id) => /\d/.test(id) || this.targets.has(id)) ? parsed : null;
    if (close === raw.length - 1) {
      if (bare) return this.list(bare);
      if (internal.test(inner)) return this.list(paths(inner), undefined, raw);
      return /^P[a-z0-9]{4,}\.\d/.test(inner) ? this.reject() : raw;
    }
    const closed = raw.endsWith(")");
    const destination = raw.slice(close + 2, closed ? -1 : undefined).trim();
    const target = destination.replace(/\s+"citation"$/, "");
    const href = target.replace(/^<(.+)>$/, "$1");
    const label =
      close > 0 && (target !== destination || bare || internal.test(inner) || !inner.trim())
        ? undefined
        : inner;
    if (internal.test(href))
      return closed ? this.list(paths(href), label, raw) : this.reject(label);
    const ids = handles(href);
    if (!ids) return /^P[a-z0-9]{4,}[.,]/.test(href) ? this.reject(label) : raw;
    return closed ? this.list(bare ?? ids, label) : this.reject(label);
  }

  private list(ids: string[], label?: string, direct?: string) {
    if (!ids.length) return this.reject(label);
    const groups = new Map<CitedDocument, Set<number>>();
    let missing = false;
    for (const id of ids) {
      const target = this.targets.get(id);
      if (!target) {
        if (direct || label !== undefined) return this.reject(label);
        this.rejected++;
        missing = true;
        continue;
      }
      const { doc, index } = target;
      const indices = groups.get(doc) ?? new Set<number>();
      if (index !== undefined) indices.add(index);
      groups.set(doc, indices);
    }
    const links = [...groups].map(([doc, indices], i) =>
      group(doc, indices, i === 0 ? label : undefined),
    );
    if (missing) links.push(unavailable);
    const rendered = links.join(", ");
    if (direct && rendered !== direct) this.repaired++;
    return rendered;
  }

  private reject(label?: string) {
    this.rejected++;
    return label === "" ? "]" : (label ?? unavailable);
  }
}
