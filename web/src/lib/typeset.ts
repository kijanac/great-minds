import {
  addHyphenation,
  breakLines,
  InvalidInputError,
  prepare,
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

export function setParagraph(
  node: HastNode,
  width: number,
  measure: (text: string, style?: string) => number,
  noteSize: string,
): Paragraph | null {
  const runs = prose(node, noteSize);
  if (!runs.length || width <= 0) return null;
  const prepared = prepare(runs, measure);
  const starts = prepared.starts;
  if (!starts || prepared.words.length < 2) return null;
  const { lines } = breakLines(addHyphenation(prepared, hyphenate, measure), width);
  if (lines.length < 2 || lines.some((line) => line.residual < 0)) return null;

  const parts: Paragraph = new Map();
  let index = 0;
  let offset = 0;
  for (const run of runs) {
    const fragments: Fragment[] = [];
    const limit = offset + run.text.length;
    let from = offset;
    while (from < limit) {
      const line = lines[index];
      if (!line) return null;
      const next = lines[index + 1];
      const until = next ? starts[next.start] + (next.startOffset ?? 0) : Infinity;
      const to = Math.min(until, limit);
      if (!(to > from)) return null;
      fragments.push({
        text: run.text.slice(from - offset, to - offset),
        wordSpacing: line.wordSpacing,
        letterSpacing: line.letterSpacing,
        hang: from === starts[line.start] + (line.startOffset ?? 0) ? line.startHang : 0,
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

export function typeset(
  root: HTMLElement,
  tree: HastNode,
  layouts: Record<number, Paragraph | undefined>,
  streamed = false,
) {
  const canvas = document.createElement("canvas").getContext("2d");
  if (!canvas) return;
  const paragraphs = new Map<number, HastNode>();
  for (const node of tree.children ?? []) {
    const offset = node.position?.start?.offset;
    if (node.tagName === "p" && offset !== undefined) paragraphs.set(offset, node);
  }
  const pane = root.closest("[data-reading-pane]");
  const visible = new Set<Element>();
  const clear = () => {
    for (const offset of Object.keys(layouts)) delete layouts[Number(offset)];
  };
  const fit = (element: Element) => {
    const offset = Number(element.getAttribute("data-block-offset"));
    const node = paragraphs.get(offset);
    if (!node || layouts[offset]) return;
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
      const parts = setParagraph(node, width, measure, noteSize);
      if (parts) layouts[offset] = parts;
    } catch (error) {
      if (!(error instanceof InvalidInputError)) throw error;
    }
  };
  const viewport = new IntersectionObserver(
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
  const edge = streamed ? (pane?.getBoundingClientRect().bottom ?? window.innerHeight) : -Infinity;
  for (const element of root.querySelectorAll(":scope > p[data-block-offset]")) {
    if (!streamed || element.getBoundingClientRect().top >= edge) viewport.observe(element);
  }
  let frame: number;
  const remeasure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() =>
      preserveSelection(root, () => {
        clear();
        visible.forEach(fit);
      }),
    );
  };
  let width = root.getBoundingClientRect().width;
  const resize = new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === width) return;
    width = entry.contentRect.width;
    remeasure();
  });
  resize.observe(root);
  document.fonts.addEventListener("loadingdone", remeasure);
  return () => {
    document.fonts.removeEventListener("loadingdone", remeasure);
    cancelAnimationFrame(frame);
    viewport.disconnect();
    resize.disconnect();
    clear();
  };
}
