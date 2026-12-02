import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

import { newUuid } from "@great-minds/client";

export type {
  WithElementRef,
  WithoutChild,
  WithoutChildren,
  WithoutChildrenOrChild,
} from "#lib/components/ui/types.ts";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function isAbortError(error: unknown): error is Error {
  return error instanceof Error && error.name === "AbortError";
}

export function genId(prefix: string) {
  return `${prefix}-${newUuid()}`;
}

export function slugToTitle(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

export function accessText(access: { can_ask: boolean; can_change: boolean }): string {
  if (access.can_change) return access.can_ask ? "can ask and make changes" : "can make changes";
  return access.can_ask ? "can ask" : "read only";
}

export function formatShortDate(date: Date | null): string {
  if (date === null) return "";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatRelativeDate(date: Date): string {
  const now = new Date();
  const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Fallback used only when no LLM-generated title is available. Include
// parent dir for nested paths so numbered chapter files (e.g.
// .../market/02.md) don't collapse to ambiguous labels like "02".
export function docDisplayName(path: string): string {
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return path;
  const last = parts[parts.length - 1].replace(/\.md$/, "");
  if (parts[0] === "wiki") {
    return slugToTitle(last);
  }
  if (parts.length >= 3) {
    return `${parts[parts.length - 2]}/${last}`;
  }
  return last;
}

export function displayTitle(path: string, title?: string | null): string {
  return title || docDisplayName(path);
}

export const sectionLabel = (from: number, to: number = from) =>
  from === to ? `§${from + 1}` : `§${from + 1}–${to + 1}`;
