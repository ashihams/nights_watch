/**
 * ContextProvider built from local data only: the plan, the violated rules,
 * recent policy evaluations for the run, and its checkpoints.
 * No network or LLM dependency.
 */
import { listCheckpointsForRun } from "../../checkpoints/store.js";
import {
  sqliteHistoryProvider,
  type StoredEvaluation,
} from "../../history/index.js";
import type { Checkpoint } from "../../types/checkpoint.js";
import type { RuleResult } from "../../types/policy.js";
import type {
  ContextProvider,
  ContextRequest,
  ExplanationContext,
} from "./types.js";

/** How many recent evaluations / checkpoints to include in the prompt context. */
const RECENT_LIMIT = 5;

export interface LocalContextSources {
  listEvaluations(runId: string): StoredEvaluation[];
  listCheckpoints(runId: string): Checkpoint[];
}

const defaultSources: LocalContextSources = {
  listEvaluations: (runId) => sqliteHistoryProvider.listEvaluations(runId),
  listCheckpoints: listCheckpointsForRun,
};

function firedRuleNames(ruleTraceJson: string): string {
  try {
    const trace = JSON.parse(ruleTraceJson) as RuleResult[];
    const names = trace.filter((r) => r.fired).map((r) => r.ruleName);
    return names.length ? names.join(",") : "none";
  } catch {
    return "unknown";
  }
}

function tryRead<T>(
  label: string,
  read: () => T,
  errors: string[],
): T | null {
  try {
    return read();
  } catch (err) {
    errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

export function createLocalContextProvider(
  sources: LocalContextSources = defaultSources,
): ContextProvider {
  return {
    name: "local",

    async gather(request: ContextRequest): Promise<ExplanationContext> {
      const { plan, evaluation, report, runId } = request;
      const errors: string[] = [];

      const evaluations = tryRead("history", () => sources.listEvaluations(runId), errors);
      const checkpoints = tryRead("checkpoints", () => sources.listCheckpoints(runId), errors);

      const planStep = plan.steps.find((s) => s.id === report.stepId);
      const violated = evaluation.ruleTrace.filter((r) => r.fired);
      const priorCheckpoint = checkpoints
        ?.filter((cp) => cp.id !== evaluation.checkpointId)
        .at(-1);

      const lines = [
        `Plan goal: ${plan.goal} (max budget $${plan.maxBudget})`,
        `Plan steps: ${[...plan.steps]
          .sort((a, b) => a.order - b.order)
          .map((s) => `${s.id}→${s.expectedTool}`)
          .join(", ")}`,
        `Violated rules: ${
          violated.length
            ? violated.map((r) => `${r.ruleName} (${r.detail})`).join("; ")
            : "none"
        }`,
      ];
      if (evaluations) {
        lines.push(
          `Recent steps: ${
            evaluations
              .slice(-RECENT_LIMIT)
              .map((e) => `${e.stepId} score=${e.score} fired=${firedRuleNames(e.ruleTraceJson)}`)
              .join("; ") || "none"
          }`,
        );
      }
      if (checkpoints) {
        lines.push(
          `Checkpoints: ${
            checkpoints
              .slice(-RECENT_LIMIT)
              .map((cp) => `${cp.label} ($${cp.budgetConsumed} spent)`)
              .join("; ") || "none"
          }`,
        );
      }

      const expectation = planStep
        ? `the plan expected ${planStep.expectedTool} for "${planStep.id}" within $${plan.maxBudget}`
        : `"${report.stepId}" is not a step in the plan`;
      const note = priorCheckpoint
        ? `${expectation}, and the last checkpoint before this step is "${priorCheckpoint.label}" ($${priorCheckpoint.budgetConsumed} spent)`
        : expectation;

      return {
        source: "local",
        tool: "local_history",
        invoked: true,
        ok: errors.length === 0,
        text: lines.join("\n"),
        note,
        error: errors.length ? errors.join("; ") : undefined,
      };
    },
  };
}

export const localContextProvider = createLocalContextProvider();
