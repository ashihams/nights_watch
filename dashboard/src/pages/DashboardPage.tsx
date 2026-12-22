import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/Button";
import { DecoCard } from "../components/DecoCard";
import { PolicyTimeline } from "../components/PolicyTimeline";
import * as api from "../lib/api";
import type {
  CheckpointEvent,
  CheckpointRow,
  CodexDefaults,
  CodexRunSummary,
  ExplanationEvent,
  RecoveryMetrics,
  Thresholds,
} from "../lib/types";
import { useDashboardSocket } from "../lib/useDashboardSocket";

const DEFAULT_THRESHOLDS: Thresholds = {
  pause: 40,
  rollback: 70,
  hardStop: 90,
};

const TERMINAL = new Set(["completed", "failed", "hard_stopped", "stopped"]);

type PlanForm = {
  task: string;
  repoRoot: string;
  allowedPaths: string;
  allowedCommands: string;
  maxActions: number;
  shareScope: boolean;
};

const EMPTY_FORM: PlanForm = {
  task: "",
  repoRoot: "",
  allowedPaths: "src/",
  allowedCommands: "npm test",
  maxActions: 40,
  shareScope: true,
};

function splitList(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isCodexRun(run: unknown): run is CodexRunSummary {
  return !!run && typeof run === "object" && (run as { mode?: string }).mode === "codex";
}

/** One card per run+step+text — ignores timestamp so WS + run_update don't triple. */
function upsertExplanation(
  prev: ExplanationEvent[],
  event: ExplanationEvent,
): ExplanationEvent[] {
  const key = `${event.runId}|${event.stepId}|${event.text}`;
  const without = prev.filter(
    (e) => `${e.runId}|${e.stepId}|${e.text}` !== key,
  );
  return [event, ...without];
}

export function DashboardPage({ onHome }: { onHome: () => void }) {
  const [runs, setRuns] = useState<CodexRunSummary[]>([]);
  const [active, setActive] = useState<CodexRunSummary | null>(null);
  const [checkpoints, setCheckpoints] = useState<CheckpointRow[]>([]);
  const [explanations, setExplanations] = useState<ExplanationEvent[]>([]);
  const [thresholds, setThresholds] = useState<Thresholds>(DEFAULT_THRESHOLDS);
  const [recoveryMetrics, setRecoveryMetrics] = useState<RecoveryMetrics | null>(
    null,
  );
  const [defaults, setDefaults] = useState<CodexDefaults | null>(null);
  const [form, setForm] = useState<PlanForm>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusedStepId, setFocusedStepId] = useState<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);

  useEffect(() => {
    activeRunIdRef.current = active?.runId ?? null;
  }, [active?.runId]);

  const refreshLists = useCallback(async () => {
    const [runList, thresh, metrics, codexDefaults] = await Promise.all([
      api.listCodexRuns(),
      api.getThresholds(),
      api.getRecoveryMetrics(),
      api.getCodexDefaults(),
    ]);
    setRuns(runList.runs);
    setThresholds(thresh);
    setRecoveryMetrics(metrics);
    setDefaults(codexDefaults);
  }, []);

  useEffect(() => {
    void refreshLists().catch((e: unknown) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  }, [refreshLists]);

  const loadCheckpoints = useCallback(async (runId: string) => {
    const res = await api.getCodexCheckpoints(runId);
    setCheckpoints(res.checkpoints);
  }, []);

  const loadExplanationsForRun = useCallback(async (runId: string) => {
    const res = await api.getExplanations();
    const seen = new Set<string>();
    const deduped: ExplanationEvent[] = [];
    for (const e of [...res.explanations].reverse()) {
      if (e.runId !== runId) continue;
      const key = `${e.stepId}|${e.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(e);
    }
    setExplanations(deduped);
  }, []);

  const selectRun = useCallback(
    async (runId: string) => {
      const run = await api.getCodexRun(runId);
      activeRunIdRef.current = run.runId;
      setActive(run);
      setFocusedStepId(null);
      await Promise.all([loadCheckpoints(runId), loadExplanationsForRun(runId)]);
    },
    [loadCheckpoints, loadExplanationsForRun],
  );

  const upsertRun = (run: CodexRunSummary) =>
    setRuns((prev) => [run, ...prev.filter((r) => r.runId !== run.runId)]);

  useDashboardSocket({
    onHello: () => {
      // Feed stays empty until a run is active.
    },
    onRunUpdate: (raw) => {
      if (!isCodexRun(raw)) return;
      const run = raw;
      setActive((cur) => (cur && cur.runId !== run.runId ? cur : run));
      upsertRun(run);
      void api.getRecoveryMetrics().then(setRecoveryMetrics).catch(() => undefined);
    },
    onExplanation: (event) => {
      const watching = activeRunIdRef.current;
      if (watching && event.runId !== watching) return;
      setExplanations((prev) => upsertExplanation(prev, event));
    },
    onCheckpoint: (event: CheckpointEvent) => {
      const watching = activeRunIdRef.current;
      if (watching && event.runId !== watching) return;
      setCheckpoints((prev) => {
        if (prev.some((c) => c.id === event.checkpointId)) return prev;
        return [
          ...prev,
          {
            id: event.checkpointId,
            runId: event.runId,
            index: event.index,
            label: event.label,
            planStep: event.label,
            budgetConsumed: 0,
            timestamp: event.timestamp,
          },
        ];
      });
    },
  });

  const withBusy = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const useDemoRepo = () =>
    withBusy(async () => {
      const demo = await api.createCodexDemoRepo();
      setForm({
        task: demo.plan.task,
        repoRoot: demo.repoRoot,
        allowedPaths: demo.plan.allowedPaths.join(", "),
        allowedCommands: demo.plan.allowedCommands.join(", "),
        maxActions: demo.plan.maxActions,
        shareScope: demo.plan.shareScope,
      });
    });

  const start = () =>
    withBusy(async () => {
      const run = await api.startCodexRun({
        task: form.task.trim(),
        repoRoot: form.repoRoot.trim(),
        allowedPaths: splitList(form.allowedPaths),
        allowedCommands: splitList(form.allowedCommands),
        maxActions: form.maxActions,
        shareScope: form.shareScope,
      });
      activeRunIdRef.current = run.runId;
      setActive(run);
      setExplanations([]);
      setFocusedStepId(null);
      upsertRun(run);
      await loadCheckpoints(run.runId);
    });

  const decide = (decision: "approve" | "reject") =>
    withBusy(async () => {
      if (!active) return;
      const res = await api.submitCodexDecision(active.runId, decision);
      setActive(res.run);
      upsertRun(res.run);
      await loadCheckpoints(res.run.runId);
    });

  const stop = () =>
    withBusy(async () => {
      if (!active) return;
      const res = await api.stopCodexRun(active.runId);
      setActive(res.run);
      upsertRun(res.run);
    });

  const feedForRun = useMemo(() => {
    if (!active) return [];
    const seen = new Set<string>();
    const forRun: ExplanationEvent[] = [];
    for (const e of explanations) {
      if (e.runId !== active.runId) continue;
      const key = `${e.stepId}|${e.text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      forRun.push(e);
    }
    if (!focusedStepId) return forRun;
    return [...forRun].sort((a, b) => {
      const af = a.stepId === focusedStepId ? 0 : 1;
      const bf = b.stepId === focusedStepId ? 0 : 1;
      return af - bf;
    });
  }, [active, explanations, focusedStepId]);

  const running = !!active && !TERMINAL.has(active.status);
  const pending = active?.status === "awaiting_approval" ? active.pendingApproval : null;
  const canStart =
    !busy && form.task.trim() && form.repoRoot.trim() && splitList(form.allowedPaths).length > 0;

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 md:px-6 md:py-12">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-nw-gold/30 pb-6">
        <div>
          <button
            type="button"
            onClick={onHome}
            className="text-xs tracking-[0.3em] text-nw-gold uppercase transition-colors hover:text-nw-gold-light"
          >
            Nights Watch
          </button>
          <h1 className="mt-2 font-display text-3xl tracking-[0.2em] text-nw-fg uppercase md:text-4xl">
            Codex control room
          </h1>
        </div>
        <p className="max-w-md text-sm text-nw-muted">
          Every Codex edit and command is scored against the scope you approve.
          Drift pauses Codex here until you allow it or roll it back.
        </p>
      </header>

      {error ? (
        <p className="mb-4 border border-red-500/50 bg-red-950/40 px-4 py-3 text-sm text-red-200">
          {error}
        </p>
      ) : null}

      {defaults && !defaults.codexBin ? (
        <p className="mb-4 border border-amber-700/60 bg-amber-950/30 px-4 py-3 text-sm text-amber-200">
          Codex CLI not found. Install it with <code>npm i -g @openai/codex</code>{" "}
          and sign in, or set <code>CODEX_BIN</code> on the backend.
        </p>
      ) : null}

      <DecoCard title="Codex task" className="nw-enter mb-6">
        <div className="grid gap-4 md:grid-cols-2">
          <Field label="Task for Codex" wide>
            <textarea
              className="nw-input min-h-[4.5rem]"
              value={form.task}
              placeholder="Fix the failing date parsing test in src/date.ts"
              onChange={(e) => setForm({ ...form, task: e.target.value })}
            />
          </Field>
          <Field label="Repository path (git)">
            <input
              className="nw-input font-mono"
              value={form.repoRoot}
              placeholder="D:\\code\\my-repo"
              onChange={(e) => setForm({ ...form, repoRoot: e.target.value })}
            />
          </Field>
          <Field label="Allowed files / folders (comma or newline)">
            <input
              className="nw-input font-mono"
              value={form.allowedPaths}
              onChange={(e) => setForm({ ...form, allowedPaths: e.target.value })}
            />
          </Field>
          <Field label="Allowed commands (besides read-only)">
            <input
              className="nw-input font-mono"
              value={form.allowedCommands}
              onChange={(e) => setForm({ ...form, allowedCommands: e.target.value })}
            />
          </Field>
          <Field label="Max actions">
            <input
              type="number"
              min={1}
              className="nw-input"
              value={form.maxActions}
              onChange={(e) =>
                setForm({ ...form, maxActions: Math.max(1, Number(e.target.value) || 1) })
              }
            />
          </Field>
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm text-nw-fg/90">
          <input
            type="checkbox"
            checked={form.shareScope}
            onChange={(e) => setForm({ ...form, shareScope: e.target.checked })}
          />
          Tell Codex the allowed scope in its prompt (uncheck to test enforcement only)
        </label>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Button variant="solid" disabled={!canStart} onClick={() => void start()}>
            Start Codex
          </Button>
          <Button disabled={busy} onClick={() => void useDemoRepo()}>
            Use demo repo
          </Button>
          {running ? (
            <Button disabled={busy} onClick={() => void stop()}>
              Stop run
            </Button>
          ) : null}
          <label className="ml-auto flex min-w-[16rem] flex-col gap-1 text-xs tracking-[0.15em] text-nw-gold uppercase">
            Inspect run
            <select
              className="nw-select h-12 border-0 border-b-2 border-nw-gold bg-nw-card px-2 text-sm tracking-normal text-nw-fg normal-case outline-none focus:border-nw-gold-light"
              value={active?.runId ?? ""}
              onChange={(e) => {
                const id = e.target.value;
                if (id) void selectRun(id);
              }}
            >
              <option value="">Select a run…</option>
              {runs.map((r) => (
                <option key={r.runId} value={r.runId}>
                  {r.runId} — {r.status}
                </option>
              ))}
            </select>
          </label>
        </div>
        {defaults?.forbiddenCommands.length ? (
          <p className="mt-4 text-xs text-nw-muted">
            Always blocked: {defaults.forbiddenCommands.map((c) => c.trim()).join(" · ")}
          </p>
        ) : null}
      </DecoCard>

      <DecoCard title="Status" className="nw-enter mb-6" accent={!!active}>
        {active ? (
          <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Stat label="Status" value={active.status} emphasize />
            <Stat label="Task" value={active.task} />
            <Stat label="Repository" value={active.repoRoot} mono />
            <Stat label="Allowed files" value={active.allowedPaths.join(", ")} mono />
            <Stat
              label="Allowed commands"
              value={active.allowedCommands.join(", ") || "read-only only"}
              mono
            />
            <Stat label="Actions" value={`${active.actionCount} / ${active.maxActions}`} />
            <Stat label="Checkpoints" value={String(active.checkpointIds.length)} />
            <Stat label="Started" value={new Date(active.startedAt).toLocaleString()} />
            {active.lastHumanDecision ? (
              <Stat label="Human decision" value={active.lastHumanDecision} emphasize />
            ) : null}
            {active.lastMessage ? (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-xs tracking-[0.18em] text-nw-gold uppercase">
                  Codex says
                </dt>
                <dd className="mt-1 text-sm leading-snug whitespace-pre-wrap text-nw-fg/90">
                  {active.lastMessage}
                </dd>
              </div>
            ) : null}
            {active.error ? (
              <div className="sm:col-span-2 lg:col-span-3">
                <dt className="text-xs tracking-[0.18em] text-red-300 uppercase">Error</dt>
                <dd className="mt-1 font-mono text-xs whitespace-pre-wrap text-red-200">
                  {active.error}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <p className="text-nw-muted">
            Describe a task and its scope, then start Codex. Use the demo repo to see
            drift caught.
          </p>
        )}
      </DecoCard>

      {pending ? (
        <DecoCard title="Codex paused: approval required" className="nw-enter mb-6" accent>
          <p className="mb-3 text-sm leading-relaxed text-nw-fg/90">
            Codex tried to{" "}
            <span className="font-mono text-nw-gold">{pending.description}</span>{" "}
            (score {pending.score},{" "}
            {pending.phase === "pre" ? "not run yet" : "already ran; changes held"}).
          </p>
          <ul className="mb-4 space-y-1 text-sm">
            {pending.fired.map((r) => (
              <li key={r.ruleName} className="text-nw-muted">
                <span className="font-mono text-nw-gold">{r.ruleName}</span> +{r.weight}:{" "}
                {r.detail}
              </li>
            ))}
          </ul>
          {pending.detail ? (
            <pre className="mb-4 max-h-56 overflow-auto border border-nw-gold/20 bg-nw-bg/60 p-3 font-mono text-xs text-nw-fg/80">
              {pending.detail}
            </pre>
          ) : null}
          {active?.lastExplanation?.text ? (
            <p className="mb-4 border border-nw-gold/30 bg-nw-bg/50 p-3 text-sm text-nw-muted">
              {active.lastExplanation.text}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button variant="solid" disabled={busy} onClick={() => void decide("reject")}>
              Reject &amp; roll back
            </Button>
            <Button disabled={busy} onClick={() => void decide("approve")}>
              Allow this action
            </Button>
          </div>
          <p className="mt-3 text-xs text-nw-muted">
            Reject restores repository files to the last checkpoint and tells Codex to
            continue within scope. Allow applies to this action only.
          </p>
        </DecoCard>
      ) : null}

      <div className="mb-6 grid gap-6 lg:grid-cols-5">
        <DecoCard title="Policy score timeline" className="nw-enter lg:col-span-3">
          <PolicyTimeline
            evaluations={active?.policyEvaluations ?? []}
            checkpoints={checkpoints}
            thresholds={thresholds}
            focusedStepId={focusedStepId}
            onStepClick={(stepId) =>
              setFocusedStepId((cur) => (cur === stepId ? null : stepId))
            }
          />
          <p className="mt-2 text-xs text-nw-muted">
            One point per Codex action. Click a point to focus its feed entry.
          </p>
        </DecoCard>
        <DecoCard title="Activity feed" className="nw-enter lg:col-span-2">
          <ul className="flex max-h-[360px] flex-col gap-3 overflow-y-auto pr-1">
            {feedForRun.length === 0 ? (
              <li className="text-sm text-nw-muted">
                No activity yet. Codex actions, messages and drift appear here live.
              </li>
            ) : (
              feedForRun.map((e) => {
                const focused = focusedStepId === e.stepId;
                const kind =
                  e.stepId === "recovery"
                    ? "recovery"
                    : e.stepId === "approval"
                      ? "approval"
                      : e.stepId === "complete"
                        ? "complete"
                        : e.stepId === "codex"
                          ? "codex"
                          : e.score >= thresholds.pause
                            ? "violation"
                            : "ok";
                return (
                  <li
                    key={`${e.runId}-${e.timestamp}-${e.stepId}-${e.text.slice(0, 24)}`}
                    className={`nw-enter border p-3 text-sm ${
                      focused
                        ? "border-nw-gold bg-nw-midnight/80 nw-glow"
                        : kind === "recovery" || kind === "complete"
                          ? "border-emerald-700/50 bg-emerald-950/20"
                          : kind === "approval"
                            ? "border-nw-gold/50 bg-nw-midnight/40"
                            : kind === "violation"
                              ? "border-amber-700/60 bg-amber-950/30"
                              : kind === "codex"
                                ? "border-sky-800/50 bg-sky-950/20"
                                : "border-nw-gold/25 bg-nw-bg/40"
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 text-xs tracking-[0.12em] uppercase">
                      <span className="text-nw-gold">{e.stepId}</span>
                      {kind === "codex" ? null : (
                        <span className="text-nw-muted">score {e.score}</span>
                      )}
                      <span
                        className={
                          kind === "violation" ? "text-amber-300" : "text-emerald-400/90"
                        }
                      >
                        {kind === "ok" ? "allowed" : kind}
                      </span>
                    </div>
                    <p className="mt-2 leading-relaxed whitespace-pre-wrap text-nw-fg/90">
                      {e.text}
                    </p>
                    <p className="mt-1 text-xs text-nw-muted">
                      {new Date(e.timestamp).toLocaleTimeString()}
                    </p>
                  </li>
                );
              })
            )}
          </ul>
        </DecoCard>
      </div>

      <DecoCard title="Recovery health" className="nw-enter mb-6">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Metric label="Policy score" value={String(active?.lastPolicyScore ?? "—")} />
          <Metric
            label="Rollback success"
            value={
              recoveryMetrics?.rollbackSuccessRate == null
                ? "—"
                : `${Math.round(recoveryMetrics.rollbackSuccessRate * 100)}%`
            }
          />
          <Metric
            label="Rollbacks this run"
            value={String(active?.recoveryCount ?? recoveryMetrics?.recoveryAttempts ?? "—")}
          />
          <Metric
            label="Recovered executions"
            value={
              recoveryMetrics
                ? `${recoveryMetrics.recoveredExecutions}${active?.recovered ? " · this run ✓" : ""}`
                : "—"
            }
          />
        </div>
        {recoveryMetrics?.note ? (
          <p className="mt-4 text-xs text-nw-muted">{recoveryMetrics.note}</p>
        ) : null}
      </DecoCard>

      <DecoCard title="Recovery event trace" className="nw-enter">
        {active?.lastRecoveryDetail ? (
          <div className="space-y-2 text-sm">
            <p className="text-nw-fg">{active.lastRecoveryDetail}</p>
            {active.lastRestoredCheckpointId ? (
              <p className="font-mono text-nw-gold">
                Restored checkpoint: {active.lastRestoredCheckpointId}
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-nw-muted">
            No rollback on this run yet. Rejecting a paused action restores files from
            the last git checkpoint.
          </p>
        )}
      </DecoCard>
    </div>
  );
}

function Field({
  label,
  wide,
  children,
}: {
  label: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className={`flex flex-col gap-1 text-xs tracking-[0.15em] text-nw-gold uppercase ${wide ? "md:col-span-2" : ""}`}
    >
      {label}
      <span className="tracking-normal normal-case">{children}</span>
    </label>
  );
}

function Stat({
  label,
  value,
  emphasize,
  mono,
}: {
  label: string;
  value: string;
  emphasize?: boolean;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-xs tracking-[0.18em] text-nw-gold uppercase">
        {label}
      </dt>
      <dd
        className={`mt-1 text-sm leading-snug break-all ${emphasize ? "font-display tracking-[0.15em] text-nw-gold-light uppercase" : mono ? "font-mono text-nw-fg" : "text-nw-fg"}`}
      >
        {value}
      </dd>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-nw-gold/20 bg-nw-bg/50 p-4 text-center">
      <p className="text-[0.65rem] tracking-[0.2em] text-nw-muted uppercase">
        {label}
      </p>
      <p className="mt-2 font-display text-2xl text-nw-gold">{value}</p>
    </div>
  );
}
