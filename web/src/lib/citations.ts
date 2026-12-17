import { hastText, type HastNode } from "#lib/markdown-plugins.ts";
import { citationPath, citedPassage, type Citation } from "@great-minds/domain";

export type { Citation };

function takeSections(nodes: HastNode[], at: number, path: string) {
  const hrefs: string[] = [];
  if (nodes[at]?.value !== " (") return hrefs;
  for (let i = at + 1; i < nodes.length; i += 2) {
    const link = nodes[i],
      href = link.properties?.href;
    if (link.tagName !== "a" || typeof href !== "string" || citationPath(href) !== path) break;
    const section = citedPassage(href);
    if (section === null || hastText(link) !== `§${section + 1}`) break;
    hrefs.push(href);
    const after = nodes[i + 1];
    if (after?.value?.startsWith(")") && hrefs.length > 1) {
      after.value = after.value.slice(1);
      nodes.splice(at, i + 1 - at);
      return hrefs;
    }
    if (after?.value !== ", ") break;
  }
  return [];
}

export function numberCitations(tree: HastNode, citations: readonly Citation[]): HastNode {
  const numbers = new Map(citations.map((citation) => [citation.path, citation.n]));
  function walk(nodes: HastNode[]) {
    for (const [index, node] of nodes.entries()) {
      if (node.children) walk(node.children);
      const href = node.properties?.href;
      if (node.tagName !== "a" || typeof href !== "string") continue;
      const path = citationPath(href),
        n = numbers.get(path);
      if (n === undefined) continue;
      node.properties = { ...node.properties, dataCitation: String(n) };
      if (node.properties.title === "citation") {
        const previous = nodes[index - 1];
        if (previous?.type === "text" && previous.value) previous.value = previous.value.trimEnd();
        const sections = takeSections(nodes, index + 1, path);
        node.reference = { label: hastText(node), hrefs: sections.length ? sections : [href] };
        node.children = [];
      }
    }
  }
  walk(tree.children ?? []);
  return tree;
}

export const answerForClipboard = (markdown: string, origin: string) =>
  markdown.replace(
    /\]\(((?:raw|wiki)\/[^)\s]+)(?: "citation")?\)/g,
    (_, href: string) => `](${new URL(`/doc/${href}`, origin).href})`,
  );

export function outlineOf(markdown: string): string[] {
  return [...markdown.matchAll(/^#{2,3}\s+(.+)$/gm)].map((match) =>
    (match[1] ?? "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim(),
  );
}

export interface OutlineEntry {
  readonly id: string;
  readonly label: string;
  readonly question: boolean;
  readonly heading: number;
}

export function conversationOutline(
  exchanges: readonly { readonly id: string; readonly query: string; readonly answer: string }[],
): OutlineEntry[] {
  const entries = exchanges.flatMap((exchange, index) => [
    ...(index === 0
      ? []
      : [{ id: `exchange-${exchange.id}`, label: exchange.query, question: true, heading: -1 }]),
    ...outlineOf(exchange.answer).map((label, heading) => ({
      id: `exchange-${exchange.id}`,
      label,
      question: false,
      heading,
    })),
  ]);
  return entries.length >= 2 ? entries : [];
}
