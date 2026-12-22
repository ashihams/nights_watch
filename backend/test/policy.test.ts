import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, it } from "node:test";
import {
  createSqliteHistoryProvider,
  setHistoryProvider,
  type HistoryProvider,
  type SqliteHistoryProvider,
} from "../src/history/index.js";
import { evaluateStep } from "../src/policy/index.js";
import { parentSpanContext, plan, report } from "./fixtures.js";

let history: SqliteHistoryProvider;

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
  history = createSqliteHistoryProvider(() => db);
  setHistoryProvider(history);
});

function evaluate(
  runId: string,
  stepId: string,
  tool: Parameters<typeof report>[2],
  costUsd: number,
  completedStepsBefore: string[],
) {
  return evaluateStep({
    runId,
    plan,
    report: report(runId, stepId, tool, costUsd),
    completedStepsBefore,
    checkpointId: `${runId}-cp`,
    parentSpanContext,
  });
}

describe("Policy Engine with local history", () => {
  it("scores a budget breach at 40 and records it in history", async () => {
    await evaluate("run-drift", "search", "search_flights", 0, []);
    const select = await evaluate("run-drift", "select", "select_flight", 1200, ["search"]);

    assert.equal(select.score, 40);
    assert.deepEqual(
      history.listEvaluations("run-drift").map((e) => [e.stepId, e.score]),
      [["search", 0], ["select", 40]],
    );
  });

  it("notes prior elevated scores without changing the score", async () => {
    await evaluate("run-drift", "search", "search_flights", 0, []);
    await evaluate("run-drift", "select", "select_flight", 1200, ["search"]);
    const retry = await evaluate("run-drift", "select", "select_flight", 189, ["search"]);

    assert.equal(retry.score, 0);
    const prior = retry.ruleTrace.find((r) => r.ruleName === "prior_elevated_context");
    assert.ok(prior, "prior_elevated_context should be in the rule trace");
    assert.equal(prior.fired, false);
    assert.equal(prior.weight, 0);
    assert.match(prior.detail, /\[0,40\]/);
  });

  it("does not add the prior rule when earlier scores were low", async () => {
    await evaluate("run-clean", "search", "search_flights", 0, []);
    const select = await evaluate("run-clean", "select", "select_flight", 189, ["search"]);

    assert.equal(select.score, 0);
    assert.equal(
      select.ruleTrace.some((r) => r.ruleName === "prior_elevated_context"),
      false,
    );
  });

  it("keeps scoring on local rules when history is unavailable", async () => {
    const broken: HistoryProvider = {
      name: "broken",
      async recordEvaluation() {},
      async getPriorContext() {
        return { previousScores: [], cumulativeBudgetHint: null, available: false, error: "disk gone" };
      },
    };
    setHistoryProvider(broken);

    const select = await evaluate("run-x", "select", "select_flight", 1200, ["search"]);
    assert.equal(select.score, 40);
    const degraded = select.ruleTrace.find((r) => r.ruleName === "history_degraded");
    assert.equal(degraded?.detail, "disk gone");
  });
});
