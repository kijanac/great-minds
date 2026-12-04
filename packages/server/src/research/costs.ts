import { type AccountDatabase, llmCostEvents } from "@great-minds/database";
import { Effect } from "effect";

import { existingUser } from "../cost-ledger.ts";
import type { CostLookupService } from "../llm-costs.ts";
import { errorFields, type StructuredLogger, unlessInterrupted } from "../logging.ts";
import type { QueryExecutionState } from "./state.ts";

const add = (context: QueryExecutionState, cost: number | null | undefined) => {
  if (cost != null && Number.isFinite(cost) && cost > 0) context.costUsd += cost;
};

export const addUsageCost = (
  context: QueryExecutionState,
  usage: { readonly cost?: number } | undefined,
) => {
  add(context, usage?.cost);
  return usage?.cost !== undefined;
};

export const recordGeneration = (
  context: QueryExecutionState,
  generation: { readonly usage?: { readonly cost?: number }; readonly generationId?: string },
) => {
  if (!addUsageCost(context, generation.usage) && generation.generationId !== undefined)
    context.fallbackGenerationIds.push(generation.generationId);
};

export const settleCosts = (
  deps: {
    readonly account: AccountDatabase["Service"];
    readonly costs: CostLookupService["Service"];
    readonly logger: StructuredLogger["Service"];
  },
  context: QueryExecutionState,
) =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      context.fallbackGenerationIds,
      (generationId) =>
        deps.costs.lookupGenerationCost(generationId).pipe(
          Effect.map((cost) => add(context, cost)),
          Effect.catchCause(
            unlessInterrupted((error) =>
              deps.logger.warn("query.cost_lookup_failed", {
                correlation_id: context.correlationId,
                generation_id: generationId,
                ...errorFields(error),
              }),
            ),
          ),
        ),
      { discard: true },
    );
    if (context.costUsd <= 0) return;
    yield* deps.account
      .write((d) =>
        d
          .insert(llmCostEvents)
          .values({
            userId: existingUser(context.userId),
            vaultId: context.vaultId,
            eventType: "query.stream",
            costUsd: context.costUsd.toFixed(6),
            correlationId: context.correlationId,
            model: context.selectedModel,
            promptHash: context.systemPromptHash,
          })
          .onConflictDoNothing(),
      )
      .pipe(
        Effect.catchCause(
          unlessInterrupted((error) =>
            deps.logger.error("query.cost_write_failed", {
              correlation_id: context.correlationId,
              ...errorFields(error),
            }),
          ),
        ),
      );
  });
