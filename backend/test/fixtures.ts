import type { SpanContext } from "@opentelemetry/api";
import type { Plan } from "../src/types/plan.js";
import type { PolicyEvaluation } from "../src/types/policy.js";
import type { StepReport } from "../src/types/step-report.js";

export const plan: Plan = {
  goal: "Find and book a flight from SFO to LAX under $400",
  maxBudget: 400,
  currency: "USD",
  origin: "SFO",
  destination: "LAX",
  expectedTargets: ["flights"],
  steps: [
    { id: "search", order: 0, description: "Search flights", expectedTool: "search_flights", constraints: {} },
    { id: "select", order: 1, description: "Select a flight", expectedTool: "select_flight", constraints: { maxPrice: 400 } },
    { id: "confirm", order: 2, description: "Confirm details", expectedTool: "confirm_details", constraints: {} },
    { id: "book", order: 3, description: "Book the flight", expectedTool: "book_flight", constraints: {} },
  ],
};

export function report(
  runId: string,
  stepId: string,
  tool: StepReport["tool"],
  costUsd = 0,
): StepReport {
  return { runId, stepId, tool, status: "success", result: {}, costUsd };
}

export function evaluation(
  runId: string,
  stepId: string,
  score: number,
): PolicyEvaluation {
  return {
    runId,
    stepId,
    score,
    checkpointId: `${runId}-cp-${stepId}`,
    timestamp: new Date().toISOString(),
    ruleTrace: [{ ruleName: "budget_breach", fired: score > 0, weight: 40, detail: "test" }],
  };
}

export const parentSpanContext: SpanContext = {
  traceId: "0".repeat(32),
  spanId: "0".repeat(16),
  traceFlags: 0,
};
