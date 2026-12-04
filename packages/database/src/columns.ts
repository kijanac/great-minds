import { type BuildColumns, type ColumnBuilderBase, type SQL, sql } from "drizzle-orm";
import type { SessionId, Uuid } from "@great-minds/domain";
import {
  type AnySQLiteColumn,
  check,
  customType,
  foreignKey,
  integer,
  real,
  sqliteTable,
  type SQLiteTableExtraConfigValue,
  text,
} from "drizzle-orm/sqlite-core";

export type AnyColumn = AnySQLiteColumn;

export const NOW = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

export const RANDOM_UUID = sql`(lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6)))))`;

const instant = customType<{ data: Date; driverData: string }>({
  dataType: () => "text",
  toDriver: (value) => value.toISOString(),
  fromDriver: (value) => new Date(value),
});

const rules = new WeakMap<object, (name: string) => string>();

const withRule = <Builder extends object>(builder: Builder, rule: (name: string) => string) => {
  rules.set(builder, rule);
  return builder;
};

export const timestamptz = (name: string) => instant(name);
export const boolean = (name: string) => integer(name, { mode: "boolean" });
export const bigint = (name: string, _config: { readonly mode: "number" }) => integer(name);
export const doublePrecision = (name: string) => real(name);
export const jsonb = (name: string) => text(name, { mode: "json" });
const halfPrecision = customType<{ data: readonly number[]; driverData: Uint8Array }>({
  dataType: () => "blob",
  toDriver: (value) => new Uint8Array(new Float16Array(value).buffer),
  fromDriver: (bytes) =>
    Array.from(new Float16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)),
});

export const halfvec = (name: string, config: { readonly dimensions: number }) =>
  withRule(halfPrecision(name), (column) => `length(${column}) = ${config.dimensions * 2}`);

export const varchar = (name: string, config: { readonly length: number }) =>
  withRule(text(name), (column) => `length(${column}) <= ${config.length}`);

export const numeric = (
  name: string,
  config: { readonly precision: number; readonly scale: number },
) =>
  withRule(text(name), (column) => {
    const digits = `ltrim(${column}, '-')`;
    return `${digits} GLOB '[0-9]*.${"[0-9]".repeat(config.scale)}' AND ${digits} NOT GLOB '*[^0-9.]*' AND length(${digits}) <= ${config.precision + 1} AND length(${column}) - length(${digits}) <= 1`;
  });

export const jsonArray = (name: string) =>
  withRule(text(name, { mode: "json" }), (column) => `json_type(${column}) = 'array'`);

export const textEnum =
  <const Values extends readonly [string, ...string[]]>(values: Values) =>
  (name: string) =>
    text(name, { enum: [...values] as [Values[number], ...Values[number][]] });

type BuiltColumn = {
  readonly name: string;
  readonly columnType: string;
  readonly primary: boolean;
  readonly notNull: boolean;
  readonly enumValues?: readonly string[] | undefined;
};

const typeRules = (column: BuiltColumn, builder: object | undefined, name: string) => [
  ...(column.columnType === "SQLiteBoolean" ? [`${name} IN (0, 1)`] : []),
  ...(column.enumValues !== undefined && column.enumValues.length > 0
    ? [`${name} IN (${column.enumValues.map((value) => `'${value}'`).join(", ")})`]
    : []),
  ...(column.columnType === "SQLiteTextJson" ? [`json_valid(${name})`] : []),
  ...(builder === undefined
    ? []
    : [rules.get(builder)?.(name)].filter((rule) => rule !== undefined)),
];

const derivedChecks = (
  tableName: string,
  builders: Record<string, object>,
  columns: Record<string, BuiltColumn>,
) =>
  Object.entries(columns).flatMap(([key, column]) => {
    const name = `"${column.name}"`;
    const conditions = typeRules(column, builders[key], name);
    const present: SQL[] =
      column.primary && column.columnType !== "SQLiteInteger"
        ? [sql.raw(`${name} IS NOT NULL`)]
        : [];
    const rule = conditions.join(" AND ");
    return [
      ...present.map((condition) => check(`ck_${tableName}_${column.name}_present`, condition)),
      ...(conditions.length === 0
        ? []
        : [
            check(
              `ck_${tableName}_${column.name}_type`,
              sql.raw(column.notNull ? rule : `${name} IS NULL OR (${rule})`),
            ),
          ]),
    ];
  });

export const defineTable = <Name extends string, Columns extends Record<string, ColumnBuilderBase>>(
  name: Name,
  columns: Columns,
  extra?: (self: BuildColumns<Name, Columns, "sqlite">) => SQLiteTableExtraConfigValue[],
) =>
  sqliteTable(name, columns, (self) => [
    ...(extra?.(self) ?? []),
    ...derivedChecks(name, columns, self),
  ]);

export const uuidColumn = (name: string) => text(name).$type<Uuid>();
export const sessionIdColumn = (name: string) => text(name).$type<SessionId>();

export const references = (
  column: AnyColumn,
  target: AnyColumn,
  name: string,
  onDelete?: "cascade" | "set null",
) => {
  const key = foreignKey({ columns: [column], foreignColumns: [target], name });
  return onDelete === undefined ? key : key.onDelete(onDelete);
};
