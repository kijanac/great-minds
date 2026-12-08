import { sourceDocuments, type VaultDatabase } from "@great-minds/database";
import { BadRequest, type SourceQuery } from "@great-minds/domain";
import { and, asc, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { Effect } from "effect";

import type { VaultConfigFile } from "../vaults/vault-config.ts";

export const countSources = (db: VaultDatabase) =>
  db
    .query((d) => d.select({ total: sql<number>`count(*)` }).from(sourceDocuments))
    .pipe(Effect.map((rows) => rows[0]?.total ?? 0));

const tagKey = (tag: string) => {
  const spaced = tag
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
  return spaced.length > 3 && spaced.endsWith("s") ? spaced.slice(0, -1) : spaced;
};

const storedSpaced = sql`trim(replace(replace(tag, '_', ' '), '-', ' '))`;
const storedTagKey = sql`case when length(${storedSpaced}) > 3 and substr(${storedSpaced}, -1) = 's' then substr(${storedSpaced}, 1, length(${storedSpaced}) - 1) else ${storedSpaced} end`;

export const tagCondition = (tag: string) =>
  sql`${sourceDocuments.id} in (select source_id from source_tags where ${storedTagKey} = ${tagKey(tag)})`;

export const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, "\\$&")}%`;

export const containsText = (column: SQLWrapper, text: string) =>
  sql`lower(${column}) like lower(${likePattern(text)}) escape '\\'`;

const trigramPhrase = (text: string) => `"${text.replaceAll('"', '""')}"`;

export const sourceTextCondition = (text: string, column?: "author") => {
  if ([...text].length < 3)
    return column === "author"
      ? containsText(sourceDocuments.author, text)
      : (or(
          containsText(sourceDocuments.title, text),
          containsText(sourceDocuments.author, text),
        ) ?? sql`false`);
  const phrase = column === undefined ? trigramPhrase(text) : `${column} : ${trigramPhrase(text)}`;
  return sql`${sourceDocuments}.rowid in (select rowid from source_text where source_text match ${phrase})`;
};

const datePrefix = sql`case when ${sourceDocuments.publishedDate} glob '[0-9][0-9][0-9][0-9]*' then case when substr(${sourceDocuments.publishedDate}, 5, 3) glob '-0[1-9]' or substr(${sourceDocuments.publishedDate}, 5, 3) glob '-1[0-2]' then case when substr(${sourceDocuments.publishedDate}, 8, 3) glob '-0[1-9]' or substr(${sourceDocuments.publishedDate}, 8, 3) glob '-[12][0-9]' or substr(${sourceDocuments.publishedDate}, 8, 3) glob '-3[01]' then substr(${sourceDocuments.publishedDate}, 1, 10) else substr(${sourceDocuments.publishedDate}, 1, 7) end else substr(${sourceDocuments.publishedDate}, 1, 4) end end`;

const dateBound = (bound: string, direction: ">=" | "<=") => {
  const width = sql`min(length(${datePrefix}), ${sql.raw(String(bound.length))})`;
  return sql`substr(${datePrefix}, 1, ${width}) ${sql.raw(direction)} substr(${bound}, 1, ${width})`;
};

const fieldCondition = (
  config: VaultConfigFile,
  name: string,
  value: string,
): Effect.Effect<SQL, BadRequest> => {
  const field = config.enrichedFields.find((candidate) => candidate.name === name);
  if (field === undefined) {
    const known = config.enrichedFields.map((candidate) => candidate.name);
    return Effect.fail(
      new BadRequest({
        detail:
          known.length === 0
            ? `Unknown metadata field "${name}": this vault declares no metadata fields.`
            : `Unknown metadata field "${name}": this vault's fields are ${known.join(", ")}.`,
      }),
    );
  }
  const stored = sql`${sourceDocuments.derivedExtras} -> ${name}`;
  return Effect.succeed(
    field.type === "list"
      ? sql`exists (select 1 from json_each(case when json_type(${stored}) = 'array' then ${stored} else '[]' end) as field_value where lower(field_value.value) = lower(${value}))`
      : sql`lower(${sourceDocuments.derivedExtras} ->> ${name}) = lower(${value})`,
  );
};

const sortOrder = (sort: SourceQuery["sort"]) => {
  switch (sort) {
    case "title":
      return [sql`lower(${sourceDocuments.title}) asc nulls last`, asc(sourceDocuments.id)];
    case "date_desc":
      return [sql`${datePrefix} desc nulls last`, asc(sourceDocuments.id)];
    case "date":
    case undefined:
      return [sql`${datePrefix} asc nulls last`, asc(sourceDocuments.id)];
  }
};

export const querySourceRows = (
  db: VaultDatabase,
  config: VaultConfigFile,
  query: SourceQuery,
  defaultLimit: number,
) =>
  Effect.gen(function* () {
    const conditions: SQL[] = [];
    for (const tag of query.tags ?? []) conditions.push(tagCondition(tag));
    if (query.author !== undefined && query.author !== "")
      conditions.push(sourceTextCondition(query.author, "author"));
    if (query.genre !== undefined && query.genre !== "")
      conditions.push(sql`lower(${sourceDocuments.genre}) = lower(${query.genre})`);
    if (query.date_from !== undefined) conditions.push(dateBound(query.date_from, ">="));
    if (query.date_to !== undefined) conditions.push(dateBound(query.date_to, "<="));
    for (const [name, value] of Object.entries(query.fields ?? {}))
      conditions.push(yield* fieldCondition(config, name, value));
    const where = and(...conditions);
    const limit = query.limit ?? defaultLimit;
    const offset = query.offset ?? 0;
    const [counted] = yield* db.query((d) =>
      d
        .select({ total: sql<number>`count(*)` })
        .from(sourceDocuments)
        .where(where),
    );
    const rows = yield* db.query((d) =>
      d
        .select()
        .from(sourceDocuments)
        .where(where)
        .orderBy(...sortOrder(query.sort))
        .limit(limit)
        .offset(offset),
    );
    return { rows, total: counted?.total ?? 0, limit, offset };
  });
