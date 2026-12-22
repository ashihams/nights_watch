import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createSqliteHistoryProvider } from "../src/history/index.js";
import { buildRunReport } from "../src/history/run-report.js";
import type { Checkpoint } from "../src/types/checkpoint.js";
import { evaluation } from "./fixtures.js";

function checkpoint(runId: string, index: number, label: string, budget: number): Checkpoint {
  return {
    id: `${runId}-cp-${index}`,
    runId,
    index,
    label,
    planStep: "select",
    state: {},
    budgetConsumed: budget,
    timestamp: new Date().toISOString(),
    trustContext: {},
  };
}

describe("buildRunReport", () => {
  it("reports not found when the run has no local data", () => {
    const report = buildRunReport("run-missing", {
      listEvaluations: () => [],
      listCheckpoints: () => [],
    });
    assert.equal(report.found, false);
  });

  it("lists evaluations with fired rules and checkpoints from SQLite", async () => {
    const db = new DatabaseSync(":memory:");
    const history = createSqliteHistoryProvider(() => db);
    await history.recordEvaluation(evaluation("run-r", "search", 0));
    await history.recordEvaluation(evaluation("run-r", "select", 40));

    const report = buildRunReport("run-r", {
      listEvaluations: (id) => history.listEvaluations(id),
      listCheckpoints: (id) => [
        checkpoint(id, 0, "plan_generated", 0),
        checkpoint(id, 1, "search_complete", 0),
      ],
    });
    const text = report.lines.join("\n");

    assert.equal(report.found, true);
    assert.match(text, /Policy evaluations \(2\)/);
    assert.match(text, /step=select score=40 .*fired=budget_breach\(\+40\)/);
    assert.match(text, /step=search score=0 .*fired=none/);
    assert.match(text, /label=search_complete/);
    assert.match(text, /maxScore=40 checkpoints=2 lastCheckpoint=search_complete/);
  });
});
