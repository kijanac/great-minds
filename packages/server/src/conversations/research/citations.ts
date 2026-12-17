import { createHash } from "node:crypto";

import { searchIndex, type VaultDatabase } from "@great-minds/database";
import { passageId, passageMarkers } from "@great-minds/domain";
import { sql } from "drizzle-orm";
import { Effect, Schema } from "effect";

import type { LlmMessage } from "../../platform/llm.ts";

const CitedDocument = Schema.Struct({
  prefix: Schema.String,
  path: Schema.String,
  title: Schema.String,
  passages: Schema.mutable(Schema.Array(Schema.Int)).pipe(
    Schema.withDecodingDefaultTypeKey(Effect.sync((): number[] => [])),
  ),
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

const addPassages = (passages: number[], indices: number[]) => {
  for (const i of indices) {
    if (Number.isSafeInteger(i) && i >= 0 && !passages.includes(i)) passages.push(i);
  }
};

const uniquePrefix = (documents: readonly CitedDocument[], path: string) => {
  let prefix = digest(path, 4);
  while (documents.some((doc) => doc.prefix === prefix)) prefix = digest(path, prefix.length + 1);
  return prefix;
};

export const documentHandle = (
  { documents }: CitationRegistry,
  path: string,
  title: string,
  passages: number[] = [],
) => {
  let doc = documents.find((entry) => entry.path === path);
  if (!doc) {
    doc = { prefix: uniquePrefix(documents, path), path, title, passages: [] };
    documents.push(doc);
  }
  addPassages(doc.passages, passages);
  return `P${doc.prefix}`;
};

export const passageHandle = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  title: string,
) => `${documentHandle(registry, path, title, [passage])}.${passage}`;

export const passageHeading = (
  registry: CitationRegistry,
  path: string,
  passage: number,
  title: string,
) =>
  passage < 0
    ? `${path} (document details)`
    : `${passageHandle(registry, path, passage, title)} · ${path}, passage ${passage}`;

export const shownPassages = (messages: readonly LlmMessage[]) => {
  const seen = new Map<string, Omit<CitedDocument, "title">>();
  const calls = new Map<string, string>();
  const record = (path: string, prefix: string, indices: number[]) => {
    if (!/^(?:raw|wiki)\//.test(path) || digest(path, prefix.length) !== prefix) return;
    const doc = seen.get(path) ?? { path, prefix, passages: [] };
    addPassages(doc.passages, indices);
    seen.set(path, doc);
  };
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) calls.set(call.id, call.function.name);
    }
    if (message.role !== "tool") continue;
    const tool = calls.get(message.tool_call_id);
    const text = message.content;
    if (tool === "read_document") {
      const header = /^# (\S+) \[.*\]\n(?!\n)/.exec(text);
      const cite = /^Cite this document as P([0-9a-z]{4,}); cite one passage as P\1\.N([.,])/m.exec(
        text,
      );
      if (!header || !cite) continue;
      const full = cite.index === header[0].length && cite[2] === ",";
      record(header[1]!, cite[1]!, full ? passageMarkers(text).map((m) => m.passage) : []);
    } else if (tool && ["expand_context", "search_content", "search_in_document"].includes(tool)) {
      for (const match of text.matchAll(
        /^### P([0-9a-z]{4,})\.(\d+) · (\S+), passage \2(?= — |$)/gm,
      )) {
        record(match[3]!, match[1]!, [Number(match[2])]);
      }
    }
  }
  return seen;
};

type Target = { doc: CitedDocument; index?: number };
export type CitationTargets = ReadonlyMap<string, Target>;

export const citationTargets = (
  docs: readonly CitedDocument[],
  rows: readonly { path: string; index: number }[],
): CitationTargets => {
  const targets = new Map<string, Target>();
  for (const doc of docs) {
    const target = { doc };
    targets.set(`P${doc.prefix}`, target).set(doc.path, target);
  }
  for (const { path, index } of rows) {
    const doc = targets.get(path)?.doc;
    if (!doc) continue;
    const target = { doc, index };
    targets.set(`P${doc.prefix}.${index}`, target).set(`${path}#${passageId(index)}`, target);
  }
  return targets;
};

export const indexedCitations = (
  db: VaultDatabase,
  registry: CitationRegistry,
  verbatim: readonly LlmMessage[],
) =>
  Effect.gen(function* () {
    const visible = shownPassages(verbatim);
    const shown = registry.documents.flatMap((doc) => {
      const read = visible.get(doc.path);
      return read?.prefix === doc.prefix
        ? [{ ...doc, passages: read.passages.filter((index) => doc.passages.includes(index)) }]
        : [];
    });
    const targets = shown.flatMap((doc) => doc.passages.map((index) => [doc.path, index]));
    if (!targets.length) return citationTargets(shown, []);
    const rows = yield* db.query((d) =>
      d
        .select({ path: searchIndex.path, index: searchIndex.chunkIndex })
        .from(searchIndex)
        .where(
          sql`(${searchIndex.path}, ${searchIndex.chunkIndex}) in (select value ->> 0, value ->> 1 from json_each(${JSON.stringify(targets)}))`,
        ),
    );
    return citationTargets(shown, rows);
  });
