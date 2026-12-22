/**
 * HistoryProvider backed by the SigNoz Query API.
 * Evaluations reach SigNoz through `policy.evaluation` spans, so recording is a no-op.
 */
import { fetchPriorPolicyContext } from "../signoz/query-client.js";
import type { HistoryProvider, PriorPolicyContext } from "./types.js";

export const signozHistoryProvider: HistoryProvider = {
  name: "signoz",

  async recordEvaluation(): Promise<void> {},

  async getPriorContext(runId: string): Promise<PriorPolicyContext> {
    const prior = await fetchPriorPolicyContext(runId);
    return {
      previousScores: prior.previousScores,
      cumulativeBudgetHint: prior.cumulativeBudgetHint,
      available: prior.queried,
      error: prior.error,
    };
  },
};
