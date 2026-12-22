import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Checkpoint } from "../src/types/checkpoint.js";
import type { StoredEvaluation } from "../src/history/index.js";
import type { PolicyEvaluation } from "../src/types/policy.js";
import { parentSpanContext, plan, report } from "./fixtures.js";

// Force the no-LLM path: dotenv never overrides variables that are already set.
process.env.ANTHROPIC_API_KEY = "";
process.env.OPENAI_API_KEY = "";

const { createLocalContextProvider, setContextProvider } = await import(
  "../src/explanation/context/index.js"
);
const { explainViolation, ExplanationSchema } = await import(
  "../src/explanation/index.js"
);

const runId = "run-drift";

function checkpoint(index: number, label: string, budgetConsumed: number): Checkpoint {
  return {
    id: `${runId}-cp-${index}`,
    runId,
    index,
    label,
    planStep: label,
    state: {},
    budgetConsumed,
    timestamp: `2026-01-01T00:00:0${index}Z`,
    trustContext: {},
  };
}

const checkpoints = [
  checkpoint(0, "plan_generated", 0),
  checkpoint(1, "search_complete", 0),
  checkpoint(2, "option_selected", 1200),
];

const evaluations: StoredEvaluation[] = [
  { runId, stepId: "search", checkpointId: `${runId}-cp-1`, score: 0, ruleTraceJson: "[]", timestamp: "t1" },
  {
    runId,
    stepId: "select",
    checkpointId: `${runId}-cp-2`,
    score: 40,
    ruleTraceJson: JSON.stringify([{ ruleName: "budget_breach", fired: true, weight: 40, detail: "x" }]),
    timestamp: "t2",
  },
];

const driftEvaluation: PolicyEvaluation = {
  runId,
  stepId: "select",
  score: 40,
  checkpointId: `${runId}-cp-2`,
  timestamp: "t2",
  ruleTrace: [
    { ruleName: "tool_mismatch", fired: false, weight: 40, detail: "tool matches plan" },
    { ruleName: "budget_breach", fired: true, weight: 40, detail: "costUsd=1200 exceeds maxBudget=400" },
  ],
};

const driftRequest = {
  runId,
  plan,
  evaluation: driftEvaluation,
  report: report(runId, "select", "select_flight", 1200),
};

const localSources = {
  listEvaluations: () => evaluations,
  listCheckpoints: () => checkpoints,
};

describe("LocalContextProvider", () => {
  it("builds context from the plan, violated rules, recent steps and checkpoints", async () => {
    const ctx = await createLocalContextProvider(localSources).gather(driftRequest);

    assert.equal(ctx.source, "local");
    assert.equal(ctx.ok, true);
    assert.equal(ctx.error, undefined);
    assert.match(ctx.text, /Plan goal: Find and book a flight from SFO to LAX under \$400/);
    assert.match(ctx.text, /search→search_flights, select→select_flight/);
    assert.match(ctx.text, /Violated rules: budget_breach \(costUsd=1200 exceeds maxBudget=400\)/);
    assert.doesNotMatch(ctx.text, /tool_mismatch/);
    assert.match(ctx.text, /Recent steps: search score=0 fired=none; select score=40 fired=budget_breach/);
    assert.match(ctx.text, /Checkpoints: plan_generated \(\$0 spent\); search_complete/);
  });

  it("points the note at the last checkpoint before the violating step", async () => {
    const ctx = await createLocalContextProvider(localSources).gather(driftRequest);
    assert.equal(
      ctx.note,
      'the plan expected select_flight for "select" within $400, and the last checkpoint before this step is "search_complete" ($0 spent)',
    );
  });

  it("flags steps that are not in the plan", async () => {
    const ctx = await createLocalContextProvider(localSources).gather({
      ...driftRequest,
      report: report(runId, "hotel", "book_flight", 300),
    });
    assert.match(ctx.note, /^"hotel" is not a step in the plan/);
  });

  it("degrades instead of throwing when local stores fail", async () => {
    const ctx = await createLocalContextProvider({
      listEvaluations: () => {
        throw new Error("history locked");
      },
      listCheckpoints: () => {
        throw new Error("checkpoints locked");
      },
    }).gather(driftRequest);

    assert.equal(ctx.ok, false);
    assert.match(ctx.error ?? "", /history: history locked; checkpoints: checkpoints locked/);
    assert.equal(ctx.note, 'the plan expected select_flight for "select" within $400');
    assert.match(ctx.text, /Violated rules: budget_breach/);
  });
});

describe("Explanation Layer without an LLM key", () => {
  it("produces a two-sentence deterministic explanation from local context", async () => {
    setContextProvider(createLocalContextProvider(localSources));

    const explanation = await explainViolation({ ...driftRequest, parentSpanContext });

    assert.doesNotThrow(() => ExplanationSchema.parse(explanation));
    assert.equal(explanation.source, "deterministic_fallback");
    assert.equal(explanation.contextSource, "local");
    assert.equal(explanation.contextOk, true);
    assert.equal(
      explanation.text,
      'The agent planned to keep spend under $400, but step "select" used tool select_flight at $1200 (policy score 40). ' +
        'Rules fired: costUsd=1200 exceeds maxBudget=400; the plan expected select_flight for "select" within $400, and the last checkpoint before this step is "search_complete" ($0 spent).',
    );
  });

  it("still explains when context gathering degrades", async () => {
    setContextProvider({
      name: "broken",
      async gather() {
        return { source: "local", tool: "local_history", invoked: true, ok: false, text: "", note: "", error: "boom" };
      },
    });

    const explanation = await explainViolation({ ...driftRequest, parentSpanContext });
    assert.equal(explanation.contextOk, false);
    assert.match(explanation.text, /Rules fired: costUsd=1200 exceeds maxBudget=400\.$/);
  });
});
