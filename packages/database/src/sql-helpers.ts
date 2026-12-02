import { type SQL, sql } from "drizzle-orm";

import type { AnyColumn } from "./columns.ts";

export const inUuidArray = (column: AnyColumn, ids: readonly string[]): SQL =>
  sql`${column} in (select value from json_each(${JSON.stringify(ids)}))`;

export const uuidPairs = (left: readonly string[], right: readonly string[]): SQL =>
  sql`select l.value, r.value from json_each(${JSON.stringify(left)}) l join json_each(${JSON.stringify(right)}) r on r.key = l.key`;
