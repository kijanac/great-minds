import { goto } from "$app/navigation";
import { citationPath, citedPassage, passageId, type Uuid } from "@great-minds/domain";
import type { DocumentScope } from "#lib/api/doc.ts";
import type { LinkDestination } from "#lib/markdown-links.ts";
import type { ReadingTrail } from "#lib/research-steps.ts";
import type { SourceRef } from "#lib/types.ts";
import { vaultHref } from "#lib/vault-selection.ts";

export function usePanelCard(
  scope: DocumentScope = "vault",
  vaultId: () => Uuid | null = () => null,
) {
  let selectedCard = $state<SourceRef | null>(null);
  let trail = $state<ReadingTrail | null>(null);

  function select(card: SourceRef | null, next: ReadingTrail | null = null) {
    selectedCard = card;
    trail = next;
  }

  function openPath(path: string, chunk: number | null = null) {
    select({
      type: path.startsWith("wiki/") ? "article" : "raw",
      label: path,
      document_id: null,
      title: null,
      scope: null,
      path: null,
      thinking: null,
      ranges: chunk === null ? undefined : [{ start: chunk, end: chunk }],
      full: scope === "personal" || chunk === null,
    });
  }

  function toggle(source: SourceRef) {
    select(
      selectedCard?.label === source.label
        ? null
        : { ...source, ranges: source.ranges?.map((range) => ({ ...range })) },
    );
  }

  function openTrail(next: ReadingTrail) {
    if (selectedCard?.label === next.step.source.label && next.focus === null) select(null);
    else select({ ...next.step.source }, next);
  }

  const focus = $derived.by(() => {
    const range = selectedCard?.ranges?.length === 1 ? selectedCard.ranges[0] : null;
    return trail?.focus ?? (range && range.start === range.end ? range.start : null);
  });

  function href(chunk: number | null) {
    const card = selectedCard;
    if (!card) return null;
    const hash = chunk === null ? "" : `#${passageId(chunk)}`;
    if (scope === "personal") return `/refs/${card.label}${hash}`;
    const path =
      card.type === "raw" && card.document_id
        ? `/source/${card.document_id}`
        : `/doc/${card.label}`;
    return vaultHref(`${path}${hash}`, vaultId());
  }

  function maximize() {
    const target = href(focus);
    if (target === null) return;
    select(null);
    void goto(target);
  }

  return {
    get selectedCard() {
      return selectedCard;
    },
    get trail() {
      return trail;
    },
    get focus() {
      return focus;
    },
    passageHref: (chunk: number) => href(chunk),
    close() {
      select(null);
    },
    maximize,
    onLinkClick(link: LinkDestination, event: MouseEvent) {
      if (link.kind !== "wiki" && link.kind !== "raw") return;
      event.preventDefault();
      if (link.kind === "wiki") void goto(vaultHref(`/doc/${link.href}`, vaultId()));
      else openPath(citationPath(link.href), citedPassage(link.href));
    },
    openPath,
    openTrail,
    toggle,
  };
}
