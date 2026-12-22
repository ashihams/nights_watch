/**
 * Plain-text report of one run from local SQLite (policy evaluations + checkpoints).
 * Replaces the old ClickHouse span lookup — no collector or network needed.
 */
import { listCheckpointsForRun } from "../checkpoints/store.js";
import type { Checkpoint } from "../types/checkpoint.js";
import type { RuleResult } from "../types/policy.js";
import {
  sqliteHistoryProvider,
  type StoredEvaluation,
} from "./sqlite-history-provider.js";

export interface RunReportSources {
  listEvaluations(runId: string): StoredEvaluation[];
  listCheckpoints(runId: string): Checkpoint[];
}

const defaultSources: RunReportSources = {
  listEvaluations: (runId) => sqliteHistoryProvider.listEvaluations(runId),
  listCheckpoints: listCheckpointsForRun,
};

function firedRules(ruleTraceJson: string): string {
  try {
    const trace = JSON.parse(ruleTraceJson) as RuleResult[];
    const fired = trace
      .filter((r) => r.fired)
      .map((r) => `${r.ruleName}(+${r.weight})`);
    return fired.length > 0 ? fired.join(", ") : "none";
  } catch {
    return "unreadable rule trace";
  }
}

/** Returns report lines; `found` is false when the run has no local data at all. */
export function buildRunReport(
  runId: string,
  sources: RunReportSources = defaultSources,
): { found: boolean; lines: string[] } {
  const evaluations = sources.listEvaluations(runId);
  const checkpoints = sources.listCheckpoints(runId);
  if (evaluations.length === 0 && checkpoints.length === 0) {
    return { found: false, lines: [`No local history for run=${runId}`] };
  }

  const lines = [`run=${runId}`, ``, `Policy evaluations (${evaluations.length}):`];
  for (const e of evaluations) {
    lines.push(
      `  ${e.timestamp} step=${e.stepId} score=${e.score} checkpoint=${e.checkpointId} fired=${firedRules(e.ruleTraceJson)}`,
    );
  }
  lines.push(``, `Checkpoints (${checkpoints.length}):`);
  for (const c of checkpoints) {
    lines.push(
      `  ${c.index} ${c.id} label=${c.label} step=${c.planStep} budget=$${c.budgetConsumed} ts=${c.timestamp}`,
    );
  }
  const maxScore = evaluations.reduce((m, e) => Math.max(m, e.score), 0);
  lines.push(
    ``,
    `Summary: evaluations=${evaluations.length} maxScore=${maxScore} checkpoints=${checkpoints.length} lastCheckpoint=${checkpoints.at(-1)?.label ?? "none"}`,
  );
  return { found: true, lines };
}
