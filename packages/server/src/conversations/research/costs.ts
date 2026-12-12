import type { AccountDatabase } from "@great-minds/database";
import { causeFields, unlessInterrupted } from "@great-minds/domain";
import { Effect, Option } from "effect";

import { saveQueryCost } from "../../platform/cost-ledger.ts";
import type { CostLookupService } from "../../platform/llm-costs.ts";
import type { QueryExecutionState } from "./state.ts";
import { logWarn, logError } from "../../platform/logging.ts";

export const recordGeneration = (
  context: QueryExecutionState,
  generation: { readonly usage?: { readonly cost?: number }; readonly generationId?: string },
) => {
  if (generation.usage?.cost !== undefined) context.costUsd += generation.usage.cost;
  else if (generation.generationId !== undefined)
    context.fallbackGenerationIds.push(generation.generationId);
};

export const settleCosts = (
  deps: {
    readonly account: AccountDatabase["Service"];
    readonly costs: CostLookupService["Service"];
  },
  context: QueryExecutionState,
) =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      context.fallbackGenerationIds,
      (generationId) =>
        deps.costs.lookupGenerationCost(generationId).pipe(
          Effect.map((cost) => {
            context.costUsd += Option.getOrElse(cost, () => 0);
          }),
          Effect.catchCause(
            unlessInterrupted((cause) =>
              logWarn("query.cost_lookup_failed", {
                correlation_id: context.correlationId,
                generation_id: generationId,
                ...causeFields(cause),
              }),
            ),
          ),
        ),
      { discard: true },
    );
    if (context.costUsd === 0) return;
    yield* saveQueryCost(deps.account, context.userId, {
      vaultId: context.vaultId,
      costUsd: context.costUsd.toFixed(6),
      correlationId: context.correlationId,
      model: context.selectedModel,
      promptHash: context.systemPromptHash,
    }).pipe(
      Effect.catchCause(
        unlessInterrupted((cause) =>
          logError("query.cost_write_failed", {
            correlation_id: context.correlationId,
            ...causeFields(cause),
          }),
        ),
      ),
    );
  });
