import { type AccountDatabase, llmCostEvents } from "@great-minds/database";
import { causeFields, unlessInterrupted } from "@great-minds/domain";
import { Effect } from "effect";

import { existingUser } from "../../platform/cost-ledger.ts";
import type { CostLookupService } from "../../platform/llm-costs.ts";
import { type StructuredLogger } from "../../platform/logging.ts";
import type { QueryExecutionState } from "./state.ts";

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
    readonly logger: StructuredLogger["Service"];
  },
  context: QueryExecutionState,
) =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      context.fallbackGenerationIds,
      (generationId) =>
        deps.costs.lookupGenerationCost(generationId).pipe(
          Effect.map((cost) => {
            context.costUsd += cost ?? 0;
          }),
          Effect.catchCause(
            unlessInterrupted((cause) =>
              deps.logger.warn("query.cost_lookup_failed", {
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
          unlessInterrupted((cause) =>
            deps.logger.error("query.cost_write_failed", {
              correlation_id: context.correlationId,
              ...causeFields(cause),
            }),
          ),
        ),
      );
  });
