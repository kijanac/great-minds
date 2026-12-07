import { AccountDatabase, VaultFiles } from "@great-minds/database";
import * as schema from "@great-minds/database/schema";
import { getTableColumns, getTableName, is, sql } from "drizzle-orm";
import { SQLiteTable } from "drizzle-orm/sqlite-core";
import { Effect } from "effect";

const timestamped = Object.values(schema).flatMap((table) => {
  if (!is(table, SQLiteTable)) return [];
  const columns = Object.values(getTableColumns(table))
    .filter(
      (column) => column.columnType === "SQLiteCustomColumn" && column.getSQLType() === "text",
    )
    .map((column) => column.name);
  return columns.length === 0 ? [] : [{ table: getTableName(table), columns }];
});

export const elapseStoredTimes = (ms: number) =>
  Effect.gen(function* () {
    const shift = `'-${ms / 1000} seconds'`;
    for (const db of [yield* AccountDatabase, ...(yield* (yield* VaultFiles).all)]) {
      const present = yield* db.query((d) =>
        d.all<{ readonly name: string }>(sql`select name from sqlite_master where type = 'table'`),
      );
      const names = new Set(present.map((row) => row.name));
      for (const { table, columns } of timestamped.filter((entry) => names.has(entry.table))) {
        const set = columns.map((c) => `"${c}" = strftime('%Y-%m-%dT%H:%M:%fZ', "${c}", ${shift})`);
        yield* db.write((d) => d.run(sql.raw(`update "${table}" set ${set.join(", ")}`)));
      }
    }
  });
