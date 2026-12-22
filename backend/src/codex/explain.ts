/**
 * Deterministic plain-language explanations for Codex drift (no LLM call).
 */
import type { RuleResult } from "../types/policy.js";
import type { CodexPlan } from "./types.js";

export function explainCodexDrift(input: {
  plan: CodexPlan;
  description: string;
  score: number;
  ruleTrace: RuleResult[];
  checkpointLabel: string;
  outcome: string;
}): string {
  const fired = input.ruleTrace.filter((r) => r.fired);
  const reasons = fired.length
    ? fired.map((r) => `${r.ruleName} (+${r.weight}): ${r.detail}`).join("; ")
    : "no rule fired";
  return [
    `Codex was asked to "${input.plan.task}" within [${input.plan.allowedPaths.join(", ")}],`,
    `but tried to ${input.description} (policy score ${input.score}).`,
    `Rules fired: ${reasons}.`,
    `${input.outcome} Last checkpoint: "${input.checkpointLabel}".`,
  ].join(" ");
}

/** Message returned to Codex when an action is denied or reverted. */
export function codexRedirectReason(input: {
  plan: CodexPlan;
  ruleTrace: RuleResult[];
  checkpointLabel: string;
  restored: boolean;
  byHuman: boolean;
}): string {
  const fired = input.ruleTrace.filter((r) => r.fired).map((r) => r.detail);
  const who = input.byHuman ? "The operator rejected this action" : "Nights Watch blocked this action";
  const files = input.restored
    ? ` Repository files were restored to checkpoint "${input.checkpointLabel}".`
    : "";
  const commands = input.plan.allowedCommands.length
    ? input.plan.allowedCommands.join(", ")
    : "read-only commands";
  return (
    `${who}: ${fired.join("; ") || "out of approved scope"}.${files} ` +
    `Stay within the approved scope (files: ${input.plan.allowedPaths.join(", ")}; commands: ${commands}) ` +
    `and continue the task another way. If the task truly needs this, stop and explain why.`
  );
}
