import {
  addHyphenation,
  breakLines,
  InvalidInputError,
  prepare,
  type Line,
  type Run as TextRun,
} from "fast-justify";
import { hyphenate } from "fast-justify/english";
import { tick } from "svelte";

import { rangeFromOffsets } from "#lib/anchor.ts";
import type { HastNode } from "#lib/markdown-plugins.ts";

type Fragment = {
  text: string;
  wordSpacing: number;
  letterSpacing: number;
  hang: number;
  end: "break" | "hyphen" | undefined;
};

export type Paragraph = Map<HastNode, Fragment[]>;

type Run = TextRun<string> & { node: HastNode };
type Row = Line & { from: number; until: number };
export type LineHistory = { text: string; rows: Row[] };

const inline = new Set(["p", "a", "em", "strong", "mark", "sup", "span", "del"]);

function prose(node: HastNode, noteSize: string) {
  const runs: Run[] = [];
  function visit(child: HastNode, style: string): boolean {
    if (child.type === "text") {
      const text = child.value ?? "";
      if (
        /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]|[\u200b-\u200f\u202a-\u202e\u2066-\u2069\u00ad]/u.test(
          text,
        )
      )
        return false;
      if (text) runs.push({ node: child, text, style });
      return true;
    }
    if (!child.tagName || !inline.has(child.tagName)) return false;
    if (child.tagName === "em") style = `italic ${style}`;
    if (child.tagName === "strong") style = `bold ${style}`;
    if (child.tagName === "sup") style = noteSize;
    if (!(child.children ?? []).every((nested) => visit(nested, style))) return false;
    const n = child.properties?.dataCitation;
    if (typeof n === "string") {
      if (!child.reference && child.children?.[0]?.value?.startsWith("§")) return false;
      runs.push({ node: child, text: n, style: "citation", kind: "unbreakable", startEdge: 1 });
    }
    return true;
  }
  return visit(node, "") ? runs : [];
}

function breakRows(
  runs: Run[],
  width: number,
  measure: (text: string, style?: string) => number,
  history?: LineHistory,
) {
  const text = history ? runs.map((run) => run.text).join("") : "";
  const rows: Row[] = [];
  let start = 0;
  if (history) {
    for (const row of history.rows) {
      if (
        row.until >= text.length ||
        text.slice(start, row.until) !== history.text.slice(start, row.until)
      )
        break;
      rows.push(row);
      start = row.until;
    }
  }
  let skip = start;
  const tail = start
    ? runs.flatMap((run) => {
        const from = skip;
        skip = Math.max(0, skip - run.text.length);
        return from >= run.text.length ? [] : [{ ...run, text: run.text.slice(from) }];
      })
    : runs;
  const prepared = prepare(tail, measure);
  const starts = prepared.starts;
  if (!starts || prepared.words.length < (start ? 1 : 2)) return null;
  const { lines } = breakLines(addHyphenation(prepared, hyphenate, measure), width);
  if (rows.length + lines.length < 2 || lines.some((line) => line.residual < 0)) return null;
  const position = (line: Line) => start + starts[line.start] + (line.startOffset ?? 0);
  for (const [i, line] of lines.entries()) {
    const next = lines[i + 1];
    rows.push({ ...line, from: position(line), until: next ? position(next) : Infinity });
  }
  if (history) {
    history.text = text;
    history.rows = rows.slice(0, -1);
  }

  return rows;
}

export function setParagraph(
  node: HastNode,
  width: number,
  measure: (text: string, style?: string) => number,
  noteSize: string,
  history?: LineHistory,
): Paragraph | null {
  const runs = prose(node, noteSize);
  if (!runs.length || width <= 0) return null;
  const rows = breakRows(runs, width, measure, history);
  if (!rows) return null;
  const parts: Paragraph = new Map();
  let index = 0;
  let offset = 0;
  for (const run of runs) {
    const fragments: Fragment[] = [];
    const limit = offset + run.text.length;
    let from = offset;
    while (from < limit) {
      const line = rows[index];
      if (!line) return null;
      const { until } = line;
      const to = Math.min(until, limit);
      if (!(to > from)) return null;
      fragments.push({
        text: run.text.slice(from - offset, to - offset),
        wordSpacing: line.wordSpacing,
        letterSpacing: line.letterSpacing,
        hang: from === line.from ? line.startHang : 0,
        end: to !== until ? undefined : line.isHyphenated ? "hyphen" : "break",
      });
      if (to === until) index++;
      from = to;
    }
    parts.set(run.node, fragments);
    offset = limit;
  }
  return parts;
}

function preserveSelection(root: HTMLElement, reflow: () => void) {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode)
    return reflow();
  const endpoint = (node: Node, offset: number) => {
    const block = node.parentElement?.closest("p[data-block-offset]");
    if (!block || block.parentElement !== root) return () => ({ node, offset });
    const prefix = document.createRange();
    prefix.selectNodeContents(block);
    prefix.setEnd(node, offset);
    const index = prefix.toString().length;
    return () => {
      const range = rangeFromOffsets(block, index, index);
      return range && { node: range.startContainer, offset: range.startOffset };
    };
  };
  const anchor = endpoint(selection.anchorNode, selection.anchorOffset);
  const focus = endpoint(selection.focusNode, selection.focusOffset);
  const text = selection.toString();
  reflow();
  void tick().then(() => {
    if (!root.isConnected || selection.toString() === text) return;
    const start = anchor();
    const end = focus();
    if (start && end) selection.setBaseAndExtent(start.node, start.offset, end.node, end.offset);
  });
}

export function typeset(root: HTMLElement, layouts: Map<HastNode, Paragraph>, streamed: boolean) {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return;
  let paragraphs = new Map<number, HastNode>();
  const histories = new Map<number, LineHistory>();
  const pane = root.closest("[data-reading-pane]");
  const visible = new Set<Element>();
  const fit = (element: Element) => {
    const offset = Number(element.getAttribute("data-block-offset"));
    const node = paragraphs.get(offset);
    if (!node || layouts.has(node)) return;
    const viewportHeight = pane?.clientHeight ?? window.innerHeight;
    if (element.clientHeight > 3 * viewportHeight) return;
    const style = getComputedStyle(element);
    const width =
      element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (width <= 0 || style.direction !== "ltr") return;
    const ref = element.querySelector("[data-citation-ref]");
    const mono = ref ? getComputedStyle(ref).fontFamily : null;
    const note = element.querySelector("sup a, .footnote-sep");
    const noteSize = note ? getComputedStyle(note).fontSize : style.fontSize;
    const measure = (text: string, face = "") => {
      canvas.font =
        face === "citation"
          ? `10px ${mono}`
          : `${face.endsWith("px") ? face : face + style.fontSize} ${style.fontFamily}`;
      return canvas.measureText(text).width;
    };
    try {
      const history = streamed ? (histories.get(offset) ?? { text: "", rows: [] }) : undefined;
      const parts = setParagraph(node, width, measure, noteSize, history);
      if (history) histories.set(offset, history);
      if (parts) layouts.set(node, parts);
    } catch (error) {
      if (!(error instanceof InvalidInputError)) throw error;
    }
  };
  const viewport = streamed
    ? null
    : new IntersectionObserver(
        (entries) => {
          preserveSelection(root, () => {
            for (const { target, isIntersecting } of entries) {
              if (isIntersecting) {
                visible.add(target);
                fit(target);
              } else {
                visible.delete(target);
              }
            }
          });
        },
        { root: pane, rootMargin: "100% 0px" },
      );
  const update = (tree: HastNode, tail: HastNode | null) => {
    const previous = paragraphs;
    paragraphs = new Map();
    for (const node of [...(tree.children ?? []), ...(tail?.children ?? [])]) {
      const offset = node.position?.start?.offset;
      if (node.tagName === "p" && offset !== undefined) paragraphs.set(offset, node);
    }
    for (const [key, node] of previous) {
      if (paragraphs.get(key) !== node) layouts.delete(node);
      if (!paragraphs.has(key)) histories.delete(key);
    }
    viewport?.disconnect();
    visible.clear();
    const bottom = pane?.getBoundingClientRect().bottom ?? window.innerHeight;
    let inView = root.getBoundingClientRect().top < bottom;
    for (const element of root.querySelectorAll(":scope > p[data-block-offset]")) {
      if (viewport) {
        viewport.observe(element);
        if (!inView) continue;
        const rect = element.getBoundingClientRect();
        inView = rect.top < bottom;
        if (inView && rect.bottom > 0) fit(element);
      } else {
        visible.add(element);
        const offset = Number(element.getAttribute("data-block-offset"));
        if (paragraphs.get(offset) !== previous.get(offset)) fit(element);
      }
    }
  };
  let frame: number;
  const remeasure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() =>
      preserveSelection(root, () => {
        layouts.clear();
        histories.clear();
        visible.forEach(fit);
      }),
    );
  };
  let width = root.getBoundingClientRect().width;
  const resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === 0 || entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    remeasure();
  });
  resize.observe(root);
  document.fonts.addEventListener("loadingdone", remeasure);
  return {
    update,
    destroy() {
      document.fonts.removeEventListener("loadingdone", remeasure);
      cancelAnimationFrame(frame);
      viewport?.disconnect();
      resize.disconnect();
      layouts.clear();
    },
  };
}
