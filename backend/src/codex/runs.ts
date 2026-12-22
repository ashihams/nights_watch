/**
 * Codex run manager: launches Codex, scores every tool call its hooks report,
 * takes git checkpoints after in-scope work, and gates / rolls back drift.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "../config/index.js";
import {
  broadcastCheckpoint,
  broadcastExplanation,
  broadcastRunUpdate,
} from "../api/ws-hub.js";
import { saveCheckpoint } from "../checkpoints/store.js";
import { getHistoryProvider } from "../history/index.js";
import { recordPolicyScore, recordRecoveryAttempt, recordRollbackOutcome } from "../otel/index.js";
import { aggregatePolicyScore, severityForScore } from "../policy/index.js";
import {
  noteRecoveredExecution,
  noteRollbackAttempt,
} from "../recovery/process-metrics.js";
import type { RuleResult } from "../types/policy.js";
import { describeAction, isSupervisedTool, toCodexAction, type HookPayload } from "./actions.js";
import { codexRedirectReason, explainCodexDrift } from "./explain.js";
import { changedSince, isGitRepo, repoTopLevel, restore, snapshot, type GitSnapshot } from "./git.js";
import { launchCodex, type CodexLauncher } from "./launcher.js";
import { evaluateChangedFiles, evaluateCodexAction } from "./rules.js";
import {
  CodexPlanSchema,
  type CodexAction,
  type CodexPlan,
  type CodexPlanInput,
  type CodexRunStatus,
  type HookDecision,
} from "./types.js";

type Severity = ReturnType<typeof severityForScore>;
type Phase = "pre" | "post";

interface CodexCheckpoint {
  id: string;
  index: number;
  label: string;
  snap: GitSnapshot;
  timestamp: string;
}

interface GatedAction {
  id: string;
  runId: string;
  phase: Phase;
  stepId: string;
  action: CodexAction;
  description: string;
  score: number;
  severity: Severity;
  ruleTrace: RuleResult[];
  /** null while waiting for a human. */
  decision: HookDecision | null;
  createdAt: string;
  timer?: NodeJS.Timeout;
}

interface EvaluationPoint {
  stepId: string;
  score: number;
  checkpointId: string;
  fired: string[];
  description: string;
  timestamp: string;
}

export interface CodexRun {
  runId: string;
  plan: CodexPlan;
  status: CodexRunStatus;
  startedAt: string;
  endedAt?: string;
  sessionId?: string;
  pid?: number;
  actionCount: number;
  checkpoints: CodexCheckpoint[];
  evaluations: EvaluationPoint[];
  lastPolicyScore: number;
  recoveryCount: number;
  recovered: boolean;
  lastRecoveryDetail?: string;
  lastRestoredCheckpointId?: string;
  lastExplanation?: { text: string; contextSource: string; contextOk: boolean; source: string };
  lastHumanDecision?: "approve" | "reject";
  /** First action waiting for a human (head of `queue`). */
  pending?: GatedAction;
  queue: GatedAction[];
  approvedToolUseIds: Set<string>;
  lastMessage?: string;
  exitCode?: number | null;
  error?: string;
  kill?: () => void;
}

const TERMINAL: CodexRunStatus[] = ["completed", "failed", "hard_stopped", "stopped"];

export function summarizeCodexRun(run: CodexRun) {
  return {
    mode: "codex" as const,
    runId: run.runId,
    task: run.plan.task,
    status: run.status,
    repoRoot: run.plan.repoRoot,
    allowedPaths: run.plan.allowedPaths,
    allowedCommands: run.plan.allowedCommands,
    maxActions: run.plan.maxActions,
    shareScope: run.plan.shareScope,
    actionCount: run.actionCount,
    sessionId: run.sessionId ?? null,
    checkpointIds: run.checkpoints.map((c) => c.id),
    lastPolicyScore: run.lastPolicyScore,
    recoveryCount: run.recoveryCount,
    recovered: run.recovered,
    lastRecoveryDetail: run.lastRecoveryDetail,
    lastRestoredCheckpointId: run.lastRestoredCheckpointId,
    lastExplanation: run.lastExplanation,
    awaitingApproval: run.status === "awaiting_approval",
    pendingApproval: run.pending
      ? {
          actionId: run.pending.id,
          stepId: run.pending.stepId,
          phase: run.pending.phase,
          score: run.pending.score,
          description: run.pending.description,
          detail:
            run.pending.action.kind === "command"
              ? run.pending.action.command
              : run.pending.action.kind === "edit"
                ? run.pending.action.raw.slice(0, 4000)
                : run.pending.action.raw.slice(0, 2000),
          fired: run.pending.ruleTrace
            .filter((r) => r.fired)
            .map((r) => ({ ruleName: r.ruleName, weight: r.weight, detail: r.detail })),
        }
      : null,
    lastHumanDecision: run.lastHumanDecision,
    policyEvaluations: run.evaluations,
    lastMessage: run.lastMessage ?? null,
    exitCode: run.exitCode ?? null,
    error: run.error ?? null,
    startedAt: run.startedAt,
    endedAt: run.endedAt ?? null,
  };
}

export type CodexRunSummary = ReturnType<typeof summarizeCodexRun>;

export interface CodexRunManagerOptions {
  launcher?: CodexLauncher;
  hookBaseUrl?: string;
  approvalTimeoutMs?: number;
  /** Delay before killing Codex on hard stop (lets the hook reply first). */
  killDelayMs?: number;
}

export function createCodexRunManager(options: CodexRunManagerOptions = {}) {
  const launcher = options.launcher ?? launchCodex;
  const approvalTimeoutMs = options.approvalTimeoutMs ?? config.codex.approvalTimeoutSec * 1000;
  const killDelayMs = options.killDelayMs ?? 500;
  const runs = new Map<string, CodexRun>();
  const actions = new Map<string, GatedAction>();

  const hookBaseUrl = () =>
    options.hookBaseUrl || config.codex.hookBaseUrl || `http://127.0.0.1:${config.port}`;

  function publish(run: CodexRun): void {
    broadcastRunUpdate(summarizeCodexRun(run) as unknown as Record<string, unknown>);
  }

  function feed(run: CodexRun, stepId: string, score: number, text: string): void {
    broadcastExplanation({
      runId: run.runId,
      stepId,
      score,
      text,
      contextSource: "codex",
      contextOk: true,
      timestamp: new Date().toISOString(),
    });
  }

  function latestCheckpoint(run: CodexRun): CodexCheckpoint {
    const cp = run.checkpoints[run.checkpoints.length - 1];
    if (!cp) throw new Error(`run ${run.runId} has no checkpoint`);
    return cp;
  }

  function takeCheckpoint(run: CodexRun, label: string, changed: string[]): CodexCheckpoint {
    const index = run.checkpoints.length;
    const snap = snapshot(
      run.plan.repoRoot,
      `refs/nights-watch/${run.runId}/${index}`,
      `nights-watch ${run.runId} #${index} ${label}`,
    );
    const cp: CodexCheckpoint = {
      id: `${run.runId}-cp-${index}`,
      index,
      label,
      snap,
      timestamp: new Date().toISOString(),
    };
    saveCheckpoint({
      id: cp.id,
      runId: run.runId,
      index,
      label,
      planStep: label,
      state: { sha: snap.sha, tree: snap.tree, changed },
      budgetConsumed: run.actionCount,
      timestamp: cp.timestamp,
      trustContext: { repoRoot: run.plan.repoRoot, allowedPaths: run.plan.allowedPaths },
    });
    run.checkpoints.push(cp);
    broadcastCheckpoint({
      runId: run.runId,
      checkpointId: cp.id,
      label,
      index,
      timestamp: cp.timestamp,
    });
    return cp;
  }

  /** Restore files to the latest checkpoint; returns whether anything changed. */
  function rollback(run: CodexRun, why: string): { cp: CodexCheckpoint; touched: number; ok: boolean } {
    const cp = latestCheckpoint(run);
    const started = Date.now();
    try {
      const result = restore(run.plan.repoRoot, cp.snap);
      const touched = result.restored.length + result.removed.length;
      run.recoveryCount += 1;
      run.lastRestoredCheckpointId = cp.id;
      run.lastRecoveryDetail =
        touched > 0
          ? `${why}: restored ${result.restored.length} and removed ${result.removed.length} file(s) to "${cp.label}" in ${Date.now() - started}ms`
          : `${why}: files already match "${cp.label}"`;
      noteRollbackAttempt(true);
      recordRecoveryAttempt("rollback", { "run.id": run.runId });
      recordRollbackOutcome(true, { "run.id": run.runId });
      feed(run, "recovery", run.lastPolicyScore, run.lastRecoveryDetail);
      return { cp, touched, ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      run.recoveryCount += 1;
      run.lastRecoveryDetail = `${why}: rollback to "${cp.label}" failed: ${message}`;
      noteRollbackAttempt(false);
      recordRollbackOutcome(false, { "run.id": run.runId });
      feed(run, "recovery", run.lastPolicyScore, run.lastRecoveryDetail);
      return { cp, touched: 0, ok: false };
    }
  }

  async function recordEvaluation(
    run: CodexRun,
    stepId: string,
    description: string,
    score: number,
    ruleTrace: RuleResult[],
  ): Promise<void> {
    const cp = latestCheckpoint(run);
    const timestamp = new Date().toISOString();
    run.lastPolicyScore = score;
    run.evaluations.push({
      stepId,
      score,
      checkpointId: cp.id,
      fired: ruleTrace.filter((r) => r.fired).map((r) => r.ruleName),
      description,
      timestamp,
    });
    recordPolicyScore(score, { "run.id": run.runId, "step.id": stepId });
    await getHistoryProvider().recordEvaluation({
      score,
      ruleTrace,
      timestamp,
      checkpointId: cp.id,
      runId: run.runId,
      stepId,
    });
  }

  function finishRun(run: CodexRun, status: CodexRunStatus, detail: string): void {
    if (TERMINAL.includes(run.status)) return;
    run.status = status;
    run.endedAt = new Date().toISOString();
    for (const gated of [...run.queue]) {
      settle(
        run,
        gated,
        gated.phase === "pre"
          ? { decision: "deny", reason: `Nights Watch run ${status}.` }
          : { decision: "block", reason: `Nights Watch run ${status}.` },
      );
    }
    if (status === "completed" && run.recoveryCount > 0) {
      run.recovered = true;
      noteRecoveredExecution();
    }
    feed(run, "complete", run.lastPolicyScore, detail);
    publish(run);
  }

  function settle(run: CodexRun, gated: GatedAction, decision: HookDecision): void {
    if (gated.timer) clearTimeout(gated.timer);
    gated.decision = decision;
    run.queue = run.queue.filter((g) => g.id !== gated.id);
    run.pending = run.queue[0];
  }

  function resumeStatus(run: CodexRun): void {
    if (TERMINAL.includes(run.status)) return;
    run.status = run.pending ? "awaiting_approval" : "running";
  }

  function redirect(run: CodexRun, gated: GatedAction, byHuman: boolean): HookDecision {
    const { cp, touched } = rollback(
      run,
      byHuman ? "operator rejected" : `policy ${gated.severity}`,
    );
    const reason = codexRedirectReason({
      plan: run.plan,
      ruleTrace: gated.ruleTrace,
      checkpointLabel: cp.label,
      restored: touched > 0,
      byHuman,
    });
    return gated.phase === "pre" ? { decision: "deny", reason } : { decision: "block", reason };
  }

  function gate(run: CodexRun, gated: GatedAction): HookDecision {
    actions.set(gated.id, gated);
    const cp = latestCheckpoint(run);

    if (gated.severity === "medium") {
      run.queue.push(gated);
      run.pending = run.queue[0];
      run.status = "awaiting_approval";
      gated.timer = setTimeout(() => {
        if (gated.decision !== null) return;
        run.lastHumanDecision = "reject";
        settle(run, gated, redirect(run, gated, false));
        resumeStatus(run);
        feed(run, "approval", gated.score, `No decision within ${Math.round(approvalTimeoutMs / 1000)}s; denied and rolled back.`);
        publish(run);
      }, approvalTimeoutMs);
      gated.timer.unref?.();
      const text = explainCodexDrift({
        plan: run.plan,
        description: gated.description,
        score: gated.score,
        ruleTrace: gated.ruleTrace,
        checkpointLabel: cp.label,
        outcome: "Codex is paused until you approve or reject on the dashboard.",
      });
      run.lastExplanation = { text, contextSource: "codex", contextOk: true, source: "deterministic" };
      feed(run, gated.stepId, gated.score, text);
      publish(run);
      return { decision: "pending", actionId: gated.id };
    }

    const hard = gated.severity === "hard_stop";
    run.status = "recovering";
    publish(run);
    const decision = redirect(run, gated, false);
    gated.decision = decision;
    const text = explainCodexDrift({
      plan: run.plan,
      description: gated.description,
      score: gated.score,
      ruleTrace: gated.ruleTrace,
      checkpointLabel: cp.label,
      outcome: hard
        ? "Hard stop: files were rolled back and Codex was stopped."
        : "Files were rolled back and Codex was told to re-plan within scope.",
    });
    run.lastExplanation = { text, contextSource: "codex", contextOk: true, source: "deterministic" };
    feed(run, gated.stepId, gated.score, text);
    if (hard) {
      finishRun(run, "hard_stopped", `Hard stop at score ${gated.score}; Codex stopped.`);
      setTimeout(() => run.kill?.(), killDelayMs).unref?.();
    } else {
      resumeStatus(run);
      publish(run);
    }
    return decision;
  }

  async function startRun(input: CodexPlanInput): Promise<CodexRunSummary> {
    const parsed = CodexPlanSchema.parse(input);
    const root = resolve(parsed.repoRoot);
    if (!existsSync(root)) throw new Error(`repoRoot does not exist: ${root}`);
    if (!isGitRepo(root)) throw new Error(`repoRoot is not a git repository: ${root}`);
    const plan: CodexPlan = { ...parsed, repoRoot: resolve(repoTopLevel(root)) };

    const run: CodexRun = {
      runId: `codex-${randomUUID().slice(0, 8)}`,
      plan,
      status: "running",
      startedAt: new Date().toISOString(),
      actionCount: 0,
      checkpoints: [],
      evaluations: [],
      lastPolicyScore: 0,
      recoveryCount: 0,
      recovered: false,
      queue: [],
      approvedToolUseIds: new Set(),
    };
    runs.set(run.runId, run);
    takeCheckpoint(run, "task_start", []);

    try {
      const handle = launcher(plan, run.runId, hookBaseUrl(), {
        onSession: (id) => {
          run.sessionId = id;
          publish(run);
        },
        onMessage: (text) => {
          run.lastMessage = text;
          feed(run, "codex", 0, text);
          publish(run);
        },
        onUsage: () => undefined,
        onExit: (code, stderrTail) => {
          run.exitCode = code;
          if (TERMINAL.includes(run.status)) {
            publish(run);
            return;
          }
          if (code === 0) {
            finishRun(run, "completed", `Codex finished. ${run.actionCount} action(s), ${run.recoveryCount} recovery(ies).`);
          } else {
            run.error = stderrTail.trim().split(/\r?\n/).slice(-5).join("\n") || `exit code ${code}`;
            finishRun(run, "failed", `Codex exited with code ${code}. ${run.error}`);
          }
        },
      });
      run.pid = handle.pid;
      run.kill = handle.kill;
    } catch (err) {
      run.error = err instanceof Error ? err.message : String(err);
      finishRun(run, "failed", run.error);
      throw err;
    }

    feed(run, "codex", 0, `Codex started on ${plan.repoRoot}: "${plan.task}"`);
    publish(run);
    return summarizeCodexRun(run);
  }

  async function handlePreHook(runId: string, payload: HookPayload): Promise<HookDecision> {
    const run = runs.get(runId);
    if (!run) return { decision: "allow", systemMessage: `Nights Watch: unknown run ${runId}` };
    if (TERMINAL.includes(run.status)) {
      return { decision: "deny", reason: `Nights Watch run is ${run.status}; no further actions are allowed.` };
    }
    const toolName = payload.tool_name ?? "unknown";
    if (!isSupervisedTool(toolName)) return { decision: "allow" };

    run.actionCount += 1;
    const action = toCodexAction(payload);
    const description = describeAction(action, run.plan.repoRoot);
    const stepId = `action-${run.actionCount}`;
    const ruleTrace = evaluateCodexAction({ plan: run.plan, action, actionCount: run.actionCount });
    const score = aggregatePolicyScore(ruleTrace);
    const severity = severityForScore(score);
    await recordEvaluation(run, stepId, description, score, ruleTrace);

    if (severity === "low") {
      feed(run, stepId, score, `Allowed: ${description}`);
      publish(run);
      return { decision: "allow" };
    }
    return gate(run, {
      id: randomUUID(),
      runId,
      phase: "pre",
      stepId,
      action,
      description,
      score,
      severity,
      ruleTrace,
      decision: null,
      createdAt: new Date().toISOString(),
    });
  }

  async function handlePostHook(runId: string, payload: HookPayload): Promise<HookDecision> {
    const run = runs.get(runId);
    if (!run || TERMINAL.includes(run.status)) return { decision: "continue" };
    const toolName = payload.tool_name ?? "unknown";
    if (!isSupervisedTool(toolName)) return { decision: "continue" };

    const action = toCodexAction(payload);
    const description = describeAction(action, run.plan.repoRoot);
    const stepId = `action-${run.actionCount}`;
    const changed = changedSince(run.plan.repoRoot, latestCheckpoint(run).snap.tree);
    if (changed.length === 0) return { decision: "continue" };

    const rule = evaluateChangedFiles(run.plan, changed);
    const approved = run.approvedToolUseIds.has(action.toolUseId);
    if (!rule.fired || approved) {
      takeCheckpoint(run, `after_${stepId}`, changed);
      publish(run);
      return { decision: "continue" };
    }

    const ruleTrace = [rule];
    const score = aggregatePolicyScore(ruleTrace);
    const severity = severityForScore(score);
    const postStep = `${stepId}-result`;
    await recordEvaluation(run, postStep, `${description} changed ${changed.join(", ")}`, score, ruleTrace);
    if (severity === "low") {
      takeCheckpoint(run, `after_${stepId}`, changed);
      publish(run);
      return { decision: "continue" };
    }
    return gate(run, {
      id: randomUUID(),
      runId,
      phase: "post",
      stepId: postStep,
      action,
      description: `${description}, which changed ${changed.join(", ")}`,
      score,
      severity,
      ruleTrace,
      decision: null,
      createdAt: new Date().toISOString(),
    });
  }

  function getActionDecision(actionId: string): HookDecision | null {
    const gated = actions.get(actionId);
    if (!gated) return null;
    return gated.decision ?? { decision: "pending", actionId };
  }

  function decide(runId: string, decision: "approve" | "reject"): CodexRunSummary {
    const run = runs.get(runId);
    if (!run) throw new Error(`unknown run ${runId}`);
    const gated = run.pending;
    if (!gated || gated.decision !== null) throw new Error(`run ${runId} has no pending action`);
    run.lastHumanDecision = decision;

    if (decision === "approve") {
      if (gated.phase === "pre") {
        run.approvedToolUseIds.add(gated.action.toolUseId);
        settle(run, gated, { decision: "allow", systemMessage: "Nights Watch: operator approved this action." });
      } else {
        const changed = changedSince(run.plan.repoRoot, latestCheckpoint(run).snap.tree);
        takeCheckpoint(run, `approved_${gated.stepId}`, changed);
        settle(run, gated, { decision: "continue", systemMessage: "Nights Watch: operator approved these changes." });
      }
      resumeStatus(run);
      feed(run, "approval", gated.score, `Operator approved: ${gated.description}`);
    } else {
      run.status = "recovering";
      publish(run);
      settle(run, gated, redirect(run, gated, true));
      resumeStatus(run);
      feed(run, "approval", gated.score, `Operator rejected: ${gated.description}. Codex was told to continue within scope.`);
    }
    publish(run);
    return summarizeCodexRun(run);
  }

  function stopRun(runId: string): CodexRunSummary {
    const run = runs.get(runId);
    if (!run) throw new Error(`unknown run ${runId}`);
    finishRun(run, "stopped", "Run stopped by operator.");
    run.kill?.();
    return summarizeCodexRun(run);
  }

  return {
    startRun,
    handlePreHook,
    handlePostHook,
    getActionDecision,
    decide,
    stopRun,
    getRun: (runId: string) => runs.get(runId),
    listRuns: () => [...runs.values()],
  };
}

export type CodexRunManager = ReturnType<typeof createCodexRunManager>;

export const codexRuns = createCodexRunManager();
