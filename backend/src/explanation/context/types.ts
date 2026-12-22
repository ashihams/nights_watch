import type { Plan } from "../../types/plan.js";
import type { PolicyEvaluation } from "../../types/policy.js";
import type { StepReport } from "../../types/step-report.js";

export interface ContextRequest {
  runId: string;
  plan: Plan;
  evaluation: PolicyEvaluation;
  report: StepReport;
}

/** Extra context the Explanation Layer folds into its prompt and fallback text. */
export interface ExplanationContext {
  /** Provider that produced the context, e.g. "local". */
  source: string;
  /** Tool or query used to gather it (recorded on the explanation span). */
  tool: string;
  invoked: boolean;
  ok: boolean;
  /** Raw context for the LLM prompt; may be empty. */
  text: string;
  /** Clause (no trailing period) appended to the deterministic fallback explanation. */
  note: string;
  error?: string;
}

/**
 * Exploratory context for explaining a policy violation.
 * Must never throw: failures degrade to `ok: false`.
 */
export interface ContextProvider {
  readonly name: string;
  gather(request: ContextRequest): Promise<ExplanationContext>;
}
