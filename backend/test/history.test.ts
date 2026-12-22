import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { createSqliteHistoryProvider } from "../src/history/index.js";
import { evaluation } from "./fixtures.js";

function memoryProvider() {
  const db = new DatabaseSync(":memory:");
  return { db, history: createSqliteHistoryProvider(() => db) };
}

describe("SqliteHistoryProvider", () => {
  it("returns an empty, available context for a run with no history", async () => {
    const { history } = memoryProvider();
    const prior = await history.getPriorContext("run-empty");
    assert.deepEqual(prior, {
      previousScores: [],
      cumulativeBudgetHint: null,
      available: true,
    });
  });

  it("stores evaluations and returns prior scores in order", async () => {
    const { history } = memoryProvider();
    await history.recordEvaluation(evaluation("run-a", "search", 0));
    await history.recordEvaluation(evaluation("run-a", "select", 40));
    await history.recordEvaluation(evaluation("run-a", "select", 0));

    const prior = await history.getPriorContext("run-a");
    assert.deepEqual(prior.previousScores, [0, 40, 0]);
    assert.equal(prior.available, true);

    const stored = history.listEvaluations("run-a");
    assert.deepEqual(
      stored.map((e) => [e.stepId, e.score]),
      [["search", 0], ["select", 40], ["select", 0]],
    );
    assert.deepEqual(JSON.parse(stored[1]!.ruleTraceJson)[0].fired, true);
  });

  it("keeps runs isolated", async () => {
    const { history } = memoryProvider();
    await history.recordEvaluation(evaluation("run-a", "select", 40));
    await history.recordEvaluation(evaluation("run-b", "search", 0));

    assert.deepEqual((await history.getPriorContext("run-a")).previousScores, [40]);
    assert.deepEqual((await history.getPriorContext("run-b")).previousScores, [0]);
  });

  it("reads the budget hint from the latest checkpoint when present", async () => {
    const { db, history } = memoryProvider();
    db.exec(`CREATE TABLE checkpoints (run_id TEXT, idx INTEGER, budget_consumed REAL, ts TEXT)`);
    db.prepare(`INSERT INTO checkpoints VALUES (?, ?, ?, ?)`).run("run-a", 1, 0, "2026-01-01T00:00:01Z");
    db.prepare(`INSERT INTO checkpoints VALUES (?, ?, ?, ?)`).run("run-a", 2, 189, "2026-01-01T00:00:02Z");

    const prior = await history.getPriorContext("run-a");
    assert.equal(prior.cumulativeBudgetHint, 189);
  });

  it("degrades instead of throwing when the database is unusable", async () => {
    const { db, history } = memoryProvider();
    db.close();

    await assert.doesNotReject(history.recordEvaluation(evaluation("run-a", "search", 0)));
    const prior = await history.getPriorContext("run-a");
    assert.equal(prior.available, false);
    assert.deepEqual(prior.previousScores, []);
    assert.ok(prior.error);
  });
});
