function wordContext(node: Node) {
  const fragment = node instanceof Element ? node : node.parentElement;
  if (fragment?.classList.contains("typeset")) return fragment.closest("p");
  return node.nodeType === Node.TEXT_NODE ? node : null;
}

export function selectionExcerpt(range: Range): string {
  const selected = withoutMarkers(range);
  if (!selected.trim()) return "";
  const start = wordContext(range.startContainer);
  const end = wordContext(range.endContainer);
  const context = document.createRange();
  let prefix = "";
  let suffix = "";
  if (start && !/^\s/.test(selected)) {
    context.selectNodeContents(start);
    context.setEnd(range.startContainer, range.startOffset);
    prefix = withoutMarkers(context).match(/\S+$/)?.[0] ?? "";
  }
  if (end && !/\s$/.test(selected)) {
    context.selectNodeContents(end);
    context.setStart(range.endContainer, range.endOffset);
    suffix = withoutMarkers(context).match(/^\S+/)?.[0] ?? "";
  }
  return (prefix + selected + suffix).replace(/\s+/g, " ").trim();
}

function withoutMarkers(range: Range): string {
  const root = range.cloneContents();
  for (const marker of root.querySelectorAll("sup")) marker.remove();
  return root.textContent ?? "";
}
