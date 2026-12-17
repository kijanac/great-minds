import { Schema } from "effect";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import { AuthMiddleware, Requires } from "./access.ts";
import { Forbidden, Validation } from "./errors.ts";
import { VaultIdParams } from "./vaults.ts";

export const CostBreakdown = Schema.Struct({
  key: Schema.String,
  total_usd: Schema.String,
  event_count: Schema.Number,
});
export type CostBreakdown = typeof CostBreakdown.Type;

export const CostAggregate = Schema.Struct({
  total_usd: Schema.String,
  event_count: Schema.Number,
  by_vault: Schema.Array(CostBreakdown),
  by_event_type: Schema.Array(CostBreakdown),
});
export type CostAggregate = typeof CostAggregate.Type;

export const CostQuery = Schema.Struct({
  since: Schema.optionalKey(Schema.DateFromString),
  until: Schema.optionalKey(Schema.DateFromString),
});
export type CostQuery = typeof CostQuery.Type;

export const UsageMonth = Schema.String.check(Schema.isPattern(/^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/));
const UsageQuery = Schema.Struct({
  month: UsageMonth,
  scope: Schema.Literals(["personal", "admin"]),
});
export type UsageQuery = typeof UsageQuery.Type;

const daily = { day: Schema.Int, activity: Schema.String, micros: Schema.Int };
export const Usage = Schema.Struct({
  days: Schema.Int,
  previous_days: Schema.Int,
  previous_micros: Schema.Int,
  entries: Schema.Array(
    Schema.Struct({
      ...daily,
      vault: Schema.NullOr(Schema.String),
      run: Schema.NullOr(Schema.String),
      phase: Schema.NullOr(Schema.String),
    }),
  ),
  people: Schema.Array(Schema.Struct({ ...daily, person: Schema.NullOr(Schema.String) })),
  models: Schema.Array(Schema.Struct({ ...daily, model: Schema.NullOr(Schema.String) })),
  replies: Schema.Array(
    Schema.Struct({
      day: Schema.Int,
      micros: Schema.Int,
      session_id: Schema.String,
      title: Schema.String,
    }),
  ),
});
export type Usage = typeof Usage.Type;

export const CostsApi = HttpApiGroup.make("costs")
  .add(
    HttpApiEndpoint.get("getUsage", "/costs/usage", {
      query: UsageQuery,
      success: Usage,
      error: [Forbidden, Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("getUserCosts", "/costs", {
      query: CostQuery,
      success: CostAggregate,
      error: [Validation],
    }).annotate(Requires, "account"),
    HttpApiEndpoint.get("getVaultCosts", "/vaults/:vault_id/costs", {
      params: VaultIdParams,
      query: CostQuery,
      success: CostAggregate,
      error: [Forbidden, Validation],
    }).annotate(Requires, "read"),
  )
  .middleware(AuthMiddleware);
