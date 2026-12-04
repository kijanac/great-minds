import { Effect, Schema } from "effect";

const PageLimit = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(200)),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(50)),
);

const PageOffset = Schema.NumberFromString.pipe(
  Schema.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  Schema.withDecodingDefaultTypeKey(Effect.succeed(0)),
);

export const PageParamsQuery = Schema.Struct({
  limit: PageLimit,
  offset: PageOffset,
});
export type PageParams = typeof PageParamsQuery.Type;

export const SearchablePageQuery = Schema.Struct({
  ...PageParamsQuery.fields,
  search: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isMaxLength(200)))),
});
export type SearchablePageParams = typeof SearchablePageQuery.Type;

export const PageInfo = Schema.Struct({
  limit: Schema.Number,
  offset: Schema.Number,
  total: Schema.Number,
});
export type PageInfo = typeof PageInfo.Type;

export const pageOf = <A extends Schema.Top>(item: A) =>
  Schema.Struct({
    items: Schema.Array(item),
    pagination: PageInfo,
  });
