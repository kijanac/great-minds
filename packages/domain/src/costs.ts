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

export const CostsApi = HttpApiGroup.make("costs")
  .add(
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
