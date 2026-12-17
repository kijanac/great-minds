import type { AccountDatabase } from "@great-minds/database";
import { causeFields, unlessInterrupted } from "@great-minds/domain";
import { Effect, Option } from "effect";

import { saveQueryCost } from "../../platform/cost-ledger.ts";
import type { CostLookupService } from "../../platform/llm-costs.ts";
import type { QueryExecutionState } from "./state.ts";
import { logWarn, logError } from "../../platform/logging.ts";

export const recordGeneration = (
  context: QueryExecutionState,
  model: string,
  generation: { readonly usage?: { readonly cost?: number }; readonly generationId?: string },
) => {
  const charges = (context.charges ??= []);
  if (generation.usage?.cost !== undefined) charges.push({ model, cost: generation.usage.cost });
  else if (generation.generationId !== undefined)
    charges.push({ model, generationId: generation.generationId });
};

export const settleCosts = (
  deps: {
    readonly account: AccountDatabase["Service"];
    readonly costs: CostLookupService["Service"];
  },
  context: QueryExecutionState,
) =>
  Effect.gen(function* () {
    const lookup = (generationId: string) =>
      deps.costs.lookupGenerationCost(generationId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.catchCause(
          unlessInterrupted((cause) =>
            logWarn("query.cost_lookup_failed", {
              correlation_id: context.correlationId,
              generation_id: generationId,
              ...causeFields(cause),
            }).pipe(Effect.as(undefined)),
          ),
        ),
      );
    const totals = new Map<string | null, number>();
    let legacy = context.costUsd ?? 0;
    for (const id of context.fallbackGenerationIds ?? []) legacy += (yield* lookup(id)) ?? 0;
    if (legacy) totals.set(null, legacy);
    for (const charge of context.charges ?? []) {
      const model = context.replyId ? charge.model : null;
      const cost = "cost" in charge ? charge.cost : yield* lookup(charge.generationId);
      if (cost) totals.set(model, (totals.get(model) ?? 0) + cost);
    }
    if (!totals.size) return 0;
    const rows = Array.from(totals, ([model, amount]) => ({
      vaultId: context.vaultId,
      costUsd: amount.toFixed(6),
      correlationId: model === null ? context.correlationId : `${context.correlationId}:${model}`,
      model,
      phase: model === null ? null : "reply",
      promptHash: context.systemPromptHash,
    }));
    yield* saveQueryCost(deps.account, context.userId, context.replyId, rows).pipe(
      Effect.catchCause(
        unlessInterrupted((cause) =>
          logError("query.cost_write_failed", {
            correlation_id: context.correlationId,
            ...causeFields(cause),
          }),
        ),
      ),
    );
    return rows.reduce((total, row) => total + Number(row.costUsd), 0);
  });
