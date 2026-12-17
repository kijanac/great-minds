import type { Usage } from "@great-minds/domain";

type Entry = Usage["entries"][number];
export const total = (rows: readonly { micros: number }[]) =>
  rows.reduce((n, r) => n + r.micros, 0);
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const precise = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 6,
});
export const money = (n: number, detail = false) =>
  detail ? precise.format(n / 1e6) : n > 0 && n < 5000 ? "<$0.01" : usd.format(n / 1e6);
export const monthName = (month: string, short = false) =>
  new Date(month + "-01T00:00Z").toLocaleString("en-US", {
    timeZone: "UTC",
    month: short ? "short" : "long",
  });
export function shiftMonth(month: string, delta: number) {
  const d = new Date(month + "-01T00:00Z");
  d.setUTCMonth(d.getUTCMonth() + delta);
  return d.toISOString().slice(0, 7);
}
const activities = new Map(
  Object.entries({
    "query.stream": "Ask",
    query: "Ask",
    "query.title": "Ask",
    "query.search": "Ask",
    "query.embed": "Search",
    compile: "Vault updates",
  }),
);
const phases = new Map(
  Object.entries({
    extract: "Extracting ideas",
    "ask:write_article": "Writing articles",
    "ask:propose_topics": "Proposing topics",
    "ask:same_topic": "Comparing topics",
    "ask:same_entry": "Comparing articles",
    "ask:place_in_article": "Organizing articles",
    "ask:pick_successor": "Matching earlier articles",
    "ask:pick_link_target": "Linking articles",
    "ask:check_link": "Checking links",
    "ask:find_mentions": "Finding mentions",
    "embed:ideas": "Indexing ideas",
  }),
);
const phase = (row: Entry) =>
  row.phase?.startsWith("embed:search_")
    ? "Building the search index"
    : (phases.get(row.phase ?? "") ?? row.phase ?? "Other work");
const activity = (row: { activity: string }) => activities.get(row.activity) ?? "Other activity";
const askPart = (row: Entry) =>
  row.activity === "query.title"
    ? "Conversation titles"
    : row.activity === "query.search"
      ? "Searches"
      : "Replies";
const vault = (row: Entry) => row.vault ?? "Unavailable vaults";
export type Line = { label: string; micros: number; children: Line[] };
function buckets<T>(rows: readonly T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const bucket = groups.get(k);
    if (bucket) bucket.push(row);
    else groups.set(k, [row]);
  }
  return groups;
}
function grouped<T extends { micros: number }>(
  rows: readonly T[],
  key: (r: T) => string,
  children?: (rows: T[]) => Line[],
): Line[] {
  return Array.from(buckets(rows, key), ([label, items]) => ({
    label,
    micros: total(items),
    children: children?.(items) ?? [],
  })).sort((a, b) => b.micros - a.micros);
}
function updates(rows: Entry[], month: string) {
  const runs = buckets(rows, (row) => row.run ?? `other:${vault(row)}`);
  return Array.from(runs.values(), (items) => {
    const first = items[0];
    const range = items.map((r) => r.day);
    const start = Math.min(...range),
      end = Math.max(...range);
    const date = start === end ? `${start}` : `${start}–${end}`;
    const label = first.run
      ? `${monthName(month, true)} ${date} · ${vault(first)}`
      : `${vault(first)} · grouped`;
    return { label, micros: total(items), children: grouped(items, phase), end };
  }).sort((a, b) => b.end - a.end);
}
export function ledger(data: Usage, month: string, by: string, day: number) {
  const selected = (r: { day: number }) => !day || day === r.day;
  const rows = data.entries.filter(selected);
  if (by === "Conversations") {
    const conversations = buckets(data.conversations, (r) => r.session_id);
    return Array.from(conversations.values(), (turns) => {
      let reply = 0;
      const children: Line[] = [];
      for (const turn of turns) {
        const label =
          turn.activity === "query.title"
            ? "Title generation"
            : turn.activity === "query.search"
              ? "Searches"
              : `Reply ${++reply} this month`;
        if (selected(turn))
          children.push({
            label: `${monthName(month, true)} ${turn.day} · ${label}`,
            micros: turn.micros,
            children: [],
          });
      }
      return { label: turns[0].title, micros: total(children), children };
    })
      .filter((row) => row.children.length)
      .sort((a, b) => b.micros - a.micros);
  }
  if (by === "Models")
    return grouped(
      data.models.filter(selected),
      (row) => row.model ?? "Unattributed",
      (items) => grouped(items, activity),
    );
  if (by === "People")
    return grouped(
      data.people.filter(selected),
      (r) => r.person ?? "Unassigned",
      (items) => grouped(items, activity),
    );
  if (by === "Vaults") return grouped(rows, vault, (items) => grouped(items, activity));
  return grouped(rows, activity, (items) => {
    if (items[0].activity === "compile") return updates(items, month);
    if (activity(items[0]) === "Ask")
      return grouped(items, askPart, (part) => grouped(part, vault));
    return grouped(items, vault);
  });
}
export function daily(data: Usage) {
  const amounts = Array.from({ length: data.days }, () => ({ research: 0, updates: 0 }));
  for (const row of data.entries)
    amounts[row.day - 1][row.activity === "compile" ? "updates" : "research"] += row.micros;
  return amounts;
}
