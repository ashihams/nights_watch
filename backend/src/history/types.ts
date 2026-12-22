import type { PolicyEvaluation } from "../types/policy.js";

/** Decision-support context the Policy Engine reads before scoring a step. */
export interface PriorPolicyContext {
  /** Scores of earlier policy evaluations in the same run. */
  previousScores: number[];
  cumulativeBudgetHint: number | null;
  /** False when the history backend could not be reached at all. */
  available: boolean;
  error?: string;
}

/**
 * Per-run policy history used by the Policy Engine.
 * Must never throw: failures degrade to `available: false`.
 */
export interface HistoryProvider {
  readonly name: string;
  recordEvaluation(evaluation: PolicyEvaluation): Promise<void>;
  getPriorContext(runId: string): Promise<PriorPolicyContext>;
}
