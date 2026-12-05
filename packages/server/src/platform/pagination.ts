import type { PageInfo, PageParams } from "@great-minds/domain";
import { Effect } from "effect";

type PageEnvelope<A> = {
  readonly items: readonly A[];
  readonly pagination: PageInfo;
};

type CountRow = {
  readonly total: number;
};

export const pageEnvelope = <A>(
  items: readonly A[],
  params: PageParams,
  total: number,
): PageEnvelope<A> => ({
  items,
  pagination: {
    limit: params.limit,
    offset: params.offset,
    total,
  },
});

export const oneTotal = ([row]: readonly CountRow[]) =>
  row === undefined
    ? Effect.die(new Error("count query returned no rows"))
    : Effect.succeed(row.total);
