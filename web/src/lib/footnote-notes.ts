import { citationPath } from "@great-minds/domain";
import { hastText, type HastNode } from "#lib/markdown-plugins.ts";
import { linkDestination } from "#lib/markdown-links.ts";

function withoutReturns(node: HastNode, returns: string[]): HastNode {
  if (!node.children) return node;
  return {
    ...node,
    children: node.children.flatMap((child) => {
      const props = child.properties;
      if (props?.dataFootnoteBackref == null) return [withoutReturns(child, returns)];
      if (typeof props.href === "string" && props.href.startsWith("#"))
        returns.push(props.href.slice(1));
      return [];
    }),
  };
}

function attribution(content: HastNode) {
  const blocks = content.children?.filter((child) => child.type !== "text" || child.value?.trim());
  if (blocks?.length !== 1 || blocks[0]?.tagName !== "p") return;
  const [anchor, text, ...rest] = blocks[0].children ?? [];
  if (
    anchor?.tagName !== "a" ||
    text?.type !== "text" ||
    rest.some((node) => node.type !== "text" || node.value?.trim())
  )
    return;
  const link = linkDestination(anchor.properties?.href);
  if (link?.kind !== "raw") return;
  const quote = /^ — "(.+)"$/s.exec(text.value?.trimEnd() ?? "")?.[1];
  if (!quote) return;
  const label = hastText(anchor);
  const date = / \((\d{4}(?:-\d\d(?:-\d\d)?)?)\)$/.exec(label);
  return {
    link,
    path: citationPath(link.href),
    title: date ? label.slice(0, date.index) : label,
    date: date?.[1],
    quote,
  };
}

export function footnotes(tree: HastNode) {
  const section = tree.children?.find((node) => node.properties?.dataFootnotes != null);
  const list = section?.children?.find((node) => node.tagName === "ol");
  return (list?.children ?? [])
    .filter((node) => node.tagName === "li")
    .map((node, index) => {
      const returns: string[] = [];
      const id = node.properties?.id;
      const content = withoutReturns({ type: "root", children: node.children }, returns);
      return {
        n: index + 1,
        id: typeof id === "string" ? id : undefined,
        returns,
        content,
        source: attribution(content),
      };
    });
}

export type Footnote = ReturnType<typeof footnotes>[number];
